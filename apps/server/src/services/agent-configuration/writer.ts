import { agentConfigurationMachines, agentConfigurationRevisions } from '@monitoring/database'
import { MONITORING_CONFIG_SCHEMA_VERSION } from '@monitoring/protocol'
import { eq } from 'drizzle-orm'
import { AgentConfigurationError, conflict } from './common.ts'
import type { AgentConfigurationService } from './service.ts'
import type { ActorContext, MachinePlan, MachineProposalInput } from './types.ts'

export function ensurePlanAllowed(
  ctx: AgentConfigurationService,
  plan: MachinePlan,
  input: MachineProposalInput,
): void {
  ctx.requireExpectedVersion(
    input.expectedVersion,
    plan.row.version,
    'The configuration was changed by another request. Refresh and review your changes.',
  )
  if (plan.validationIssues.length > 0) {
    const first = plan.validationIssues[0]!
    throw new AgentConfigurationError(422, first.code, first.message, {
      issues: plan.validationIssues,
    })
  }
  const requiresPreview =
    plan.proposedMode !== plan.row.mode ||
    plan.rollbackTarget !== null ||
    input.rollbackToRevision !== undefined
  if (requiresPreview && !input.previewFingerprint) {
    conflict('preview_required', 'Preview this ownership or rollback change before applying it.')
  }
  if (input.previewFingerprint) {
    ctx.verifyPreviewIssued(input.previewFingerprint, plan.fingerprint, {
      kind: 'machine',
      machineId: plan.machine.id,
    })
  }
}

export function applyPlanInTransaction(
  ctx: AgentConfigurationService,
  plan: MachinePlan,
  actor: ActorContext,
  options: {
    source?: string
    action?: string
    reason?: string | null
    expectedVersion?: number
  } = {},
): { revision: number | null; changed: boolean; status: string } {
  const now = Date.now()
  let remotePublished = false
  const result = ctx.sqlite.transaction(() => {
    const fresh = ctx.rawState(plan.machine.id)
    if (!fresh) throw new AgentConfigurationError(404, 'machine_not_found', 'Machine not found')
    if (options.expectedVersion !== undefined && fresh.version !== options.expectedVersion) {
      conflict(
        'version_conflict',
        'The configuration was changed by another request. Refresh and review your changes.',
        {
          currentVersion: fresh.version,
        },
      )
    }
    if (!plan.willMutate) {
      return { revision: null, changed: false, status: fresh.deliveryStatus }
    }
    const values: Partial<typeof agentConfigurationMachines.$inferInsert> = {
      mode: plan.proposedMode,
      profileId: plan.proposedProfileId,
      overrides: plan.proposedOverrides,
      version: fresh.version + 1,
      updatedAt: now,
      updatedBy: actor.id,
    }
    let revision: number | null = null
    if (plan.revisionNeeded && plan.newRevision !== null && plan.proposedDigest !== null) {
      revision = plan.newRevision
      values.desiredRevision = revision
      values.desiredDigest = plan.proposedDigest
      values.desiredConfig = plan.proposedMode === 'managed' ? plan.proposedConfig : null
      values.deliveryStatus = plan.supports ? 'pending' : 'unsupported'
      values.retryCount = 0
      values.nextRetryAt = null
      values.lastFailureCode = null
      values.lastFailureRevision = null
      values.lastFailureAt = null
      ctx.db
        .insert(agentConfigurationRevisions)
        .values({
          machineId: plan.machine.id,
          revision,
          generation: fresh.generation,
          mode: plan.proposedMode,
          digest: plan.proposedDigest,
          schemaVersion: MONITORING_CONFIG_SCHEMA_VERSION,
          effectiveConfig: plan.proposedMode === 'managed' ? plan.proposedConfig : null,
          previousRevision: fresh.desiredRevision > 0 ? fresh.desiredRevision : null,
          previousDigest: fresh.desiredDigest,
          source: options.source ?? plan.source,
          action: options.action ?? plan.action,
          actorType: actor.type ?? 'user',
          actorId: actor.id,
          profileId: plan.proposedProfileId,
          reason: options.reason ?? plan.reason ?? null,
          createdAt: now,
        })
        .run()
      remotePublished = true
    }
    ctx.db
      .update(agentConfigurationMachines)
      .set(values)
      .where(eq(agentConfigurationMachines.machineId, plan.machine.id))
      .run()
    return {
      revision,
      changed: true,
      status: (values.deliveryStatus as string | undefined) ?? fresh.deliveryStatus,
    }
  })()
  if (result.changed) {
    const change =
      options.action === 'rollback'
        ? 'reverted'
        : plan.proposedMode === 'local'
          ? 'local'
          : 'desired'
    ctx.emitChange(
      plan.machine.id,
      change,
      result.status,
      result.revision ?? plan.row.desiredRevision,
    )
  }
  if (remotePublished) {
    ctx.delivery.publishMachine(plan.machine.id, now)
  }
  return result
}
