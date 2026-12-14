import { randomUUID } from 'node:crypto'
import { agentConfigurationMachines, agentConfigurationRevisions } from '@monitoring/database'
import type { MonitoringConfigPatch } from '@monitoring/protocol'
import { MONITORING_CONFIG_SCHEMA_VERSION } from '@monitoring/protocol'
import { eq } from 'drizzle-orm'
import { AgentConfigurationError, conflict } from './common.ts'
import { allOverrideFields } from './helpers.ts'
import { parseStoredConfig, type StateRow, supportsManagedConfig } from './mappers.ts'
import { localSnapshotDigest } from './resolver.ts'
import type { AgentConfigurationService } from './service.ts'
import type { ActorContext, MachineProposalInput } from './types.ts'

export function previewMachine(
  ctx: AgentConfigurationService,
  machineId: string,
  input: MachineProposalInput,
) {
  const plan = ctx.planMachine(
    machineId,
    input,
    input.rollbackToRevision !== undefined
      ? { forceRevision: true, source: 'rollback', action: 'rollback' }
      : {},
  )
  const issued = ctx.issuePreview(plan.fingerprint, { kind: 'machine', machineId })
  return {
    fingerprint: plan.fingerprint,
    generatedAt: issued.generatedAt,
    expiresAt: issued.expiresAt,
    preview: plan.preview,
    machines: [plan.preview],
  }
}

export function updateMachineConfiguration(
  ctx: AgentConfigurationService,
  machineId: string,
  input: MachineProposalInput,
  actor: ActorContext,
) {
  const plan = ctx.planMachine(machineId, input)
  ctx.ensurePlanAllowed(plan, input)
  if (!plan.willMutate) {
    return {
      configuration: ctx.getMachineConfiguration(machineId),
      changed: false,
      revision: null,
      preview: plan.preview,
    }
  }
  const result = ctx.applyPlanInTransaction(plan, actor, {
    expectedVersion: input.expectedVersion ?? plan.row.version,
    source: plan.rollbackTarget ? 'rollback' : 'machine',
    action: plan.action,
    reason: input.reason,
  })
  return {
    configuration: ctx.getMachineConfiguration(machineId),
    changed: result.changed,
    revision: result.revision,
    preview: plan.preview,
  }
}

export function resetMachineConfiguration(
  ctx: AgentConfigurationService,
  machineId: string,
  input: {
    scope: 'overrides' | 'inheritance' | 'local'
    expectedVersion?: number
    previewFingerprint?: string
    reason?: string
  },
  actor: ActorContext,
) {
  const row = ctx.ensureState(machineId)
  if (input.scope === 'local') {
    return ctx.updateMachineConfiguration(
      machineId,
      {
        mode: 'local',
        expectedVersion: input.expectedVersion,
        previewFingerprint: input.previewFingerprint,
        reason: input.reason,
      },
      actor,
    )
  }
  if (input.scope === 'inheritance') {
    const fields = allOverrideFields(row.overrides as MonitoringConfigPatch)
    return ctx.updateMachineConfiguration(
      machineId,
      {
        profileId: null,
        resetOverrides: fields,
        expectedVersion: input.expectedVersion,
        previewFingerprint: input.previewFingerprint,
        reason: input.reason,
      },
      actor,
    )
  }
  const fields = allOverrideFields(row.overrides as MonitoringConfigPatch)
  return ctx.updateMachineConfiguration(
    machineId,
    {
      resetOverrides: fields,
      expectedVersion: input.expectedVersion,
      previewFingerprint: input.previewFingerprint,
      reason: input.reason,
    },
    actor,
  )
}

export function previewRollback(
  ctx: AgentConfigurationService,
  machineId: string,
  revision: number,
) {
  const plan = ctx.planMachine(
    machineId,
    { rollbackToRevision: revision },
    { forceRevision: true, source: 'rollback', action: 'rollback' },
  )
  const issued = ctx.issuePreview(plan.fingerprint, { kind: 'machine', machineId })
  return {
    fingerprint: plan.fingerprint,
    generatedAt: issued.generatedAt,
    expiresAt: issued.expiresAt,
    preview: plan.preview,
    machines: [plan.preview],
    targetRevision: revision,
  }
}

export function rollbackMachine(
  ctx: AgentConfigurationService,
  machineId: string,
  input: {
    revision: number
    expectedVersion?: number
    previewFingerprint?: string
    reason?: string
  },
  actor: ActorContext,
) {
  const plan = ctx.planMachine(
    machineId,
    {
      rollbackToRevision: input.revision,
      expectedVersion: input.expectedVersion,
      previewFingerprint: input.previewFingerprint,
      reason: input.reason,
    },
    { forceRevision: true, source: 'rollback', action: 'rollback' },
  )
  const proposalInput: MachineProposalInput = {
    rollbackToRevision: input.revision,
    expectedVersion: input.expectedVersion,
    previewFingerprint: input.previewFingerprint,
    reason: input.reason,
  }
  ctx.ensurePlanAllowed(plan, proposalInput)
  const result = ctx.applyPlanInTransaction(plan, actor, {
    expectedVersion: input.expectedVersion ?? plan.row.version,
    source: 'rollback',
    action: 'rollback',
    reason: input.reason ?? `Rollback to revision ${input.revision}`,
  })
  return {
    configuration: ctx.getMachineConfiguration(machineId),
    changed: result.changed,
    revision: result.revision,
    preview: plan.preview,
  }
}

export function retryMachine(
  ctx: AgentConfigurationService,
  machineId: string,
  input: { expectedVersion?: number; renewGeneration?: boolean; reason?: string },
  actor: ActorContext,
) {
  const machine = ctx.requireMachine(machineId)
  let row = ctx.ensureState(machineId)
  ctx.requireExpectedVersion(
    input.expectedVersion,
    row.version,
    'The configuration changed by another request. Refresh and review your changes.',
  )
  if (!supportsManagedConfig(machine)) {
    throw new AgentConfigurationError(
      422,
      'unsupported_agent',
      'This agent does not advertise monitoring_config.v1 and cannot receive centralized configuration',
    )
  }
  const observedAhead =
    row.deliveryStatus === 'out-of-sync' && row.lastFailureCode === 'agent_ahead_of_server'
  if (
    row.mode === 'local' &&
    row.desiredRevision === 0 &&
    !(input.renewGeneration && observedAhead)
  ) {
    return { configuration: ctx.getMachineConfiguration(machineId), changed: false }
  }
  const now = Date.now()
  if (input.renewGeneration) {
    if (row.mode === 'local' && row.desiredRevision === 0 && !observedAhead) {
      return { configuration: ctx.getMachineConfiguration(machineId), changed: false }
    }
    const newGeneration = randomUUID()
    const revision = Math.max(row.desiredRevision, row.appliedRevision ?? 0) + 1
    const digest = row.mode === 'managed' ? row.desiredDigest : localSnapshotDigest()
    if (!digest)
      throw new AgentConfigurationError(
        400,
        'invalid_configuration',
        'No desired configuration to retry',
      )
    ctx.sqlite.transaction(() => {
      const fresh = ctx.rawState(machineId)
      if (!fresh) throw new AgentConfigurationError(404, 'machine_not_found', 'Machine not found')
      ctx.db
        .update(agentConfigurationMachines)
        .set({
          generation: newGeneration,
          version: fresh.version + 1,
          desiredRevision: revision,
          desiredDigest: digest,
          deliveryStatus: 'pending',
          retryCount: 0,
          nextRetryAt: null,
          lastFailureCode: null,
          lastFailureRevision: null,
          lastFailureAt: null,
          updatedAt: now,
          updatedBy: actor.id,
        })
        .where(eq(agentConfigurationMachines.machineId, machineId))
        .run()
      ctx.db
        .insert(agentConfigurationRevisions)
        .values({
          machineId,
          revision,
          generation: newGeneration,
          mode: fresh.mode,
          digest,
          schemaVersion: MONITORING_CONFIG_SCHEMA_VERSION,
          effectiveConfig: fresh.mode === 'managed' ? parseStoredConfig(fresh.desiredConfig) : null,
          previousRevision: fresh.desiredRevision > 0 ? fresh.desiredRevision : null,
          previousDigest: fresh.desiredDigest,
          source: 'retry',
          action: 'renew-generation',
          actorType: actor.type ?? 'user',
          actorId: actor.id,
          profileId: fresh.profileId,
          reason: input.reason?.trim() || 'Renew configuration lineage generation',
          createdAt: now,
        })
        .run()
    })()
    row = ctx.rawState(machineId) as StateRow
    ctx.emitChange(machineId, 'desired', 'pending', row.desiredRevision)
    ctx.delivery.publishMachine(machineId, now)
    return { configuration: ctx.getMachineConfiguration(machineId), changed: true }
  }
  if (row.deliveryStatus === 'out-of-sync' && row.lastFailureCode === 'agent_ahead_of_server') {
    conflict(
      'new_generation_required',
      'The agent reports a newer revision from this server lineage. Renew the generation before retrying.',
    )
  }
  if (row.deliveryStatus === 'unsupported') {
    throw new AgentConfigurationError(
      422,
      'unsupported_agent',
      'The agent does not support centralized configuration',
    )
  }
  ctx.db
    .update(agentConfigurationMachines)
    .set({
      deliveryStatus: 'pending',
      retryCount: 0,
      nextRetryAt: null,
      lastFailureCode: null,
      lastFailureRevision: null,
      lastFailureAt: null,
      updatedAt: now,
      updatedBy: actor.id,
    })
    .where(eq(agentConfigurationMachines.machineId, machineId))
    .run()
  ctx.emitChange(machineId, 'retrying', 'pending', row.desiredRevision)
  ctx.delivery.publishMachine(machineId, now)
  return { configuration: ctx.getMachineConfiguration(machineId), changed: true }
}
