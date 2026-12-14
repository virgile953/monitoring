import { agentConfigurationMachines, agentConfigurationRevisions } from '@monitoring/database'
import type {
  BulkConfigurationAction,
  BulkConfigurationApplyDTO,
  BulkConfigurationPreviewDTO,
  CollectorId,
  MachineConfigurationPreviewDTO,
  MonitoringConfigPatch,
} from '@monitoring/protocol'
import { COLLECTOR_IDS, MONITORING_CONFIG_SCHEMA_VERSION } from '@monitoring/protocol'
import { eq } from 'drizzle-orm'
import { AgentConfigurationError, previewFingerprint } from './common.ts'
import { allOverrideFields } from './helpers.ts'
import { isMachineOnline, supportsManagedConfig } from './mappers.ts'
import { patchFingerprintValue, validateConfigPatch } from './resolver.ts'
import type { AgentConfigurationService } from './service.ts'
import type { ActorContext, MachinePlan, MachineProposalInput } from './types.ts'

export function validateBulkAction(
  ctx: AgentConfigurationService,
  action: BulkConfigurationAction,
): void {
  switch (action.type) {
    case 'assign-profile':
      if (!action.profileId || !ctx.getProfileRow(action.profileId)) {
        throw new AgentConfigurationError(400, 'invalid_profile', 'A valid profile is required')
      }
      break
    case 'set-overrides':
      if (action.overrides !== undefined) {
        const checked = validateConfigPatch(action.overrides)
        if (!checked.ok) {
          throw new AgentConfigurationError(
            400,
            'invalid_configuration',
            checked.issues[0]?.message ?? 'Invalid overrides',
            { issues: checked.issues },
          )
        }
      }
      break
    case 'set-mode':
      if (action.mode !== 'local' && action.mode !== 'managed') {
        throw new AgentConfigurationError(400, 'invalid_action', 'A target mode is required')
      }
      break
    case 'enable-collector':
      if (!action.collector || !(COLLECTOR_IDS as readonly string[]).includes(action.collector)) {
        throw new AgentConfigurationError(400, 'invalid_collector', 'A known collector is required')
      }
      break
    case 'remove-profile':
    case 'reset-overrides':
    case 'retry':
      break
    default:
      throw new AgentConfigurationError(400, 'invalid_action', 'Unsupported bulk action')
  }
}

export function planBulkMachine(
  ctx: AgentConfigurationService,
  machineId: string,
  action: BulkConfigurationAction,
): {
  plan: MachinePlan | null
  status: 'changed' | 'unchanged' | 'skipped' | 'error'
  code?: string
  message?: string
  preview: MachineConfigurationPreviewDTO
} {
  const machine = ctx.machinesService.getRow(machineId)
  if (!machine) {
    const preview: MachineConfigurationPreviewDTO = {
      machineId,
      machineName: machineId,
      currentOwnership: 'local',
      proposedOwnership: 'local',
      ownershipChange: null,
      currentProfileId: null,
      proposedProfileId: null,
      proposedProfileName: null,
      currentOverrides: {},
      proposedOverrides: {},
      currentConfig: null,
      proposedConfig: null,
      changes: [],
      changed: false,
      origins: {},
      validationIssues: [
        { field: 'machineId', code: 'invalid_configuration', message: 'Machine not found' },
      ],
      warnings: [],
      supportsManagement: false,
      online: false,
      unsupported: true,
      locallyRestricted: false,
      expectedDelivery: 'unsupported',
      expectedRevision: null,
      generation: '',
      digest: null,
      expectedVersion: 0,
      currentStatus: 'local',
    }
    return {
      plan: null,
      status: 'error',
      code: 'machine_not_found',
      message: `Machine ${machineId} was not found`,
      preview,
    }
  }
  const row = ctx.ensureState(machineId)
  const supports = supportsManagedConfig(machine)
  const requiresManagedCapability =
    action.type === 'assign-profile' ||
    action.type === 'set-overrides' ||
    action.type === 'reset-overrides' ||
    action.type === 'enable-collector' ||
    (action.type === 'set-mode' && action.mode === 'managed')
  if (!supports && requiresManagedCapability) {
    const basePlan = ctx.planMachine(machineId, {})
    const preview: MachineConfigurationPreviewDTO = {
      ...basePlan.preview,
      changed: false,
      validationIssues: [
        ...basePlan.preview.validationIssues,
        {
          field: 'capability',
          code: 'unsupported_collector',
          message: 'Agent does not support centralized configuration',
        },
      ],
      warnings: [
        ...basePlan.preview.warnings,
        'Upgrade the agent to enable centralized configuration',
      ],
    }
    return {
      plan: null,
      status: 'error',
      code: 'unsupported_agent',
      message: 'Agent does not support centralized configuration',
      preview,
    }
  }
  if (action.type === 'retry') {
    const plan = ctx.planMachine(machineId, {}, {})
    const supports = supportsManagedConfig(machine)
    let status: 'changed' | 'unchanged' | 'skipped' | 'error' = 'unchanged'
    let code: string | undefined
    let message: string | undefined
    if (!supports) {
      status = 'error'
      code = 'unsupported_agent'
      message = 'Agent does not support centralized configuration'
    } else if (row.mode === 'local' && row.desiredRevision === 0) {
      status = 'unchanged'
    } else if (row.deliveryStatus === 'synchronized' || row.deliveryStatus === 'local') {
      status = 'unchanged'
    } else {
      status = 'changed'
    }
    const preview: MachineConfigurationPreviewDTO = {
      ...plan.preview,
      changed: status === 'changed',
      expectedDelivery:
        status === 'changed'
          ? isMachineOnline(machine)
            ? 'awaiting-ack'
            : 'pending-reconnect'
          : plan.preview.currentStatus,
    }
    return { plan, status, code, message, preview }
  }
  if (action.type === 'set-mode') {
    const input: MachineProposalInput = {
      mode: action.mode,
      expectedVersion: row.version,
      reason: action.reason,
    }
    const plan = ctx.planMachine(machineId, input)
    const fingerprint = previewFingerprint({
      kind: 'bulk',
      machineId,
      fingerprint: plan.fingerprint,
      action: action.type,
      mode: action.mode,
    })
    const preview = { ...plan.preview }
    const status =
      plan.validationIssues.length > 0 ? 'error' : !plan.willMutate ? 'unchanged' : 'changed'
    return {
      plan: { ...plan, fingerprint },
      status,
      code: plan.validationIssues[0]?.code,
      message: plan.validationIssues[0]?.message,
      preview,
    }
  }
  if (row.mode !== 'managed' && action.type !== 'remove-profile') {
    const plan = ctx.planMachine(machineId, {})
    const preview: MachineConfigurationPreviewDTO = {
      ...plan.preview,
      changed: false,
      validationIssues: [
        {
          field: 'mode',
          code: 'local_ownership',
          message:
            'Centralize this machine before applying centralized profile or override changes',
        },
      ],
    }
    return {
      plan: null,
      status: 'error',
      code: 'ownership_transition_required',
      message: 'Centralize this machine before applying centralized profile or override changes',
      preview,
    }
  }
  if (action.type === 'enable-collector') {
    const collector = action.collector as CollectorId
    const basePlan = ctx.planMachine(machineId, {})
    const currentEnabled = basePlan.proposedConfig?.enabledCollectors ?? []
    if (currentEnabled.includes(collector)) {
      const fingerprint = previewFingerprint({
        kind: 'bulk',
        machineId,
        fingerprint: basePlan.fingerprint,
        action: action.type,
        collector,
      })
      return {
        plan: { ...basePlan, fingerprint },
        status: 'unchanged',
        preview: { ...basePlan.preview, changed: false },
      }
    }
    const plan = ctx.planMachine(machineId, {
      overrides: { enabledCollectors: [...currentEnabled, collector] },
      expectedVersion: row.version,
      reason: action.reason,
    })
    const fingerprint = previewFingerprint({
      kind: 'bulk',
      machineId,
      fingerprint: plan.fingerprint,
      action: action.type,
      collector,
    })
    const changedAction =
      plan.revisionNeeded ||
      JSON.stringify(plan.proposedOverrides) !== JSON.stringify(row.overrides)
    const status =
      plan.validationIssues.length > 0 ? 'error' : changedAction ? 'changed' : 'unchanged'
    return {
      plan: { ...plan, fingerprint },
      status,
      code: plan.validationIssues[0]?.code,
      message: plan.validationIssues[0]?.message,
      preview: plan.preview,
    }
  }
  let input: MachineProposalInput
  if (action.type === 'assign-profile') {
    input = { profileId: action.profileId ?? null, expectedVersion: row.version }
  } else if (action.type === 'remove-profile') {
    if (row.mode === 'local') {
      const plan = ctx.planMachine(machineId, {})
      return { plan, status: 'unchanged', preview: plan.preview }
    }
    input = { profileId: null, expectedVersion: row.version }
  } else if (action.type === 'set-overrides') {
    input = {
      overrides: action.overrides,
      resetOverrides: action.resetOverrides,
      expectedVersion: row.version,
    }
  } else if (action.type === 'reset-overrides') {
    const fields = allOverrideFields(row.overrides as MonitoringConfigPatch)
    input = { resetOverrides: fields, expectedVersion: row.version }
  } else {
    input = {}
  }
  const plan = ctx.planMachine(machineId, input)
  const fingerprint = previewFingerprint({
    kind: 'bulk',
    machineId,
    fingerprint: plan.fingerprint,
    action: action.type,
    profileId: action.profileId ?? null,
    overrides: action.overrides ? patchFingerprintValue(action.overrides) : null,
    resetOverrides: action.resetOverrides ?? null,
    collector: action.collector ?? null,
  })
  const changedAction =
    plan.revisionNeeded ||
    plan.proposedProfileId !== row.profileId ||
    JSON.stringify(plan.proposedOverrides) !== JSON.stringify(row.overrides)
  const status =
    plan.validationIssues.length > 0 ? 'error' : changedAction ? 'changed' : 'unchanged'
  return {
    plan: { ...plan, fingerprint },
    status,
    code: plan.validationIssues[0]?.code,
    message: plan.validationIssues[0]?.message,
    preview: plan.preview,
  }
}

export function bulkResults(
  ctx: AgentConfigurationService,
  machineIds: string[],
  action: BulkConfigurationAction,
) {
  const unique = [...new Set(machineIds)]
  if (unique.length === 0) {
    throw new AgentConfigurationError(400, 'invalid_selection', 'Select at least one machine')
  }
  if (unique.length > 200) {
    throw new AgentConfigurationError(
      400,
      'selection_too_large',
      'Bulk operations are limited to 200 machines',
    )
  }
  return unique.map((machineId) => ({
    machineId,
    ...ctx.planBulkMachine(machineId, action),
  }))
}

export function bulkFingerprint(
  ctx: AgentConfigurationService,
  machineIds: string[],
  action: BulkConfigurationAction,
  entries: ReturnType<AgentConfigurationService['bulkResults']>,
): string {
  return previewFingerprint({
    kind: 'bulk',
    action: {
      type: action.type,
      profileId: action.profileId ?? null,
      overrides: action.overrides ? patchFingerprintValue(action.overrides) : null,
      resetOverrides: action.resetOverrides ?? null,
      mode: action.mode ?? null,
      collector: action.collector ?? null,
    },
    machines: entries.map((entry) => ({
      machineId: entry.machineId,
      fingerprint: entry.plan?.fingerprint ?? entry.code,
      status: entry.status,
      expectedVersion: ctx.rawState(entry.machineId)?.version ?? null,
    })),
    machineIds,
  })
}

export function previewBulk(
  ctx: AgentConfigurationService,
  input: {
    machineIds: string[]
    action: BulkConfigurationAction
    reason?: string
  },
): BulkConfigurationPreviewDTO {
  ctx.validateBulkAction(input.action)
  const entries = ctx.bulkResults(input.machineIds, input.action)
  const fingerprint = ctx.bulkFingerprint(input.machineIds, input.action, entries)
  const machineIds = [...new Set(input.machineIds)]
  const issued = ctx.issuePreview(fingerprint, { kind: 'bulk', machineIds })
  const results = entries.map((entry) => ({
    machineId: entry.machineId,
    machineName: entry.preview.machineName,
    status: entry.status,
    code: entry.code,
    message: entry.message,
    preview: entry.preview,
  }))
  return {
    fingerprint,
    generatedAt: issued.generatedAt,
    expiresAt: issued.expiresAt,
    action: input.action,
    machineIds,
    results,
    summary: {
      total: results.length,
      changed: results.filter((item) => item.status === 'changed').length,
      unchanged: results.filter((item) => item.status === 'unchanged').length,
      skipped: results.filter((item) => item.status === 'skipped').length,
      errors: results.filter((item) => item.status === 'error').length,
      offline: results.filter((item) => !item.preview.online).length,
      unsupported: results.filter((item) => item.preview.unsupported).length,
      locallyRestricted: results.filter((item) => item.preview.locallyRestricted).length,
    },
  }
}

export function applyBulk(
  ctx: AgentConfigurationService,
  input: {
    machineIds: string[]
    action: BulkConfigurationAction
    previewFingerprint: string
    reason?: string
  },
  actor: ActorContext,
): BulkConfigurationApplyDTO {
  ctx.validateBulkAction(input.action)
  const entries = ctx.bulkResults(input.machineIds, input.action)
  const expected = ctx.bulkFingerprint(input.machineIds, input.action, entries)
  ctx.verifyPreviewIssued(
    input.previewFingerprint,
    expected,
    { kind: 'bulk', machineIds: [...new Set(input.machineIds)] },
    { required: true },
  )
  if (input.action.type === 'retry') {
    const results = entries.map((entry) => {
      if (entry.status !== 'changed') {
        return {
          machineId: entry.machineId,
          machineName: entry.preview.machineName,
          status: entry.status,
          code: entry.code,
          message: entry.message,
          preview: entry.preview,
        }
      }
      try {
        const retried = ctx.retryMachine(
          entry.machineId,
          {
            expectedVersion: ctx.rawState(entry.machineId)?.version,
            reason: input.reason,
          },
          actor,
        )
        return {
          machineId: entry.machineId,
          machineName: entry.preview.machineName,
          status: retried.changed ? ('changed' as const) : ('unchanged' as const),
          preview: entry.preview,
        }
      } catch (error) {
        return {
          machineId: entry.machineId,
          machineName: entry.preview.machineName,
          status: 'error' as const,
          code: error instanceof AgentConfigurationError ? error.code : 'retry_failed',
          message: error instanceof Error ? error.message : 'Retry failed',
          preview: entry.preview,
        }
      }
    })
    return ctx.bulkApplyResult(results)
  }
  const valid = entries.filter((entry) => entry.status === 'changed' && entry.plan)
  const changedIds: string[] = []
  const now = Date.now()
  ctx.sqlite.transaction(() => {
    for (const entry of valid) {
      const plan = entry.plan as MachinePlan
      const fresh = ctx.rawState(entry.machineId)
      if (!fresh) continue
      const values: Partial<typeof agentConfigurationMachines.$inferInsert> = {
        mode: plan.proposedMode,
        profileId: plan.proposedProfileId,
        overrides: plan.proposedOverrides,
        version: fresh.version + 1,
        updatedAt: now,
        updatedBy: actor.id,
      }
      if (plan.revisionNeeded && plan.newRevision !== null && plan.proposedDigest !== null) {
        values.desiredRevision = plan.newRevision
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
            machineId: entry.machineId,
            revision: plan.newRevision,
            generation: fresh.generation,
            mode: plan.proposedMode,
            digest: plan.proposedDigest,
            schemaVersion: MONITORING_CONFIG_SCHEMA_VERSION,
            effectiveConfig: plan.proposedMode === 'managed' ? plan.proposedConfig : null,
            previousRevision: fresh.desiredRevision > 0 ? fresh.desiredRevision : null,
            previousDigest: fresh.desiredDigest,
            source: 'bulk',
            action: `bulk.${input.action.type}`,
            actorType: actor.type ?? 'user',
            actorId: actor.id,
            profileId: plan.proposedProfileId,
            reason: input.reason?.trim() || null,
            createdAt: now,
          })
          .run()
        changedIds.push(entry.machineId)
      }
      ctx.db
        .update(agentConfigurationMachines)
        .set(values)
        .where(eq(agentConfigurationMachines.machineId, entry.machineId))
        .run()
    }
  })()
  for (const machineId of changedIds) {
    ctx.emitChange(machineId, 'desired', 'pending', ctx.rawState(machineId)?.desiredRevision ?? 0)
    ctx.delivery.publishMachine(machineId, now)
  }
  const results = entries.map((entry) => ({
    machineId: entry.machineId,
    machineName: entry.preview.machineName,
    status: entry.status,
    code: entry.code,
    message: entry.message,
    preview: entry.preview,
  }))
  ctx.bus.emit('agent.configuration.summary.changed', { machineId: null })
  return ctx.bulkApplyResult(results)
}

export function bulkApplyResult(
  _ctx: AgentConfigurationService,
  results: BulkConfigurationApplyDTO['results'],
): BulkConfigurationApplyDTO {
  return {
    applied: true,
    summary: {
      total: results.length,
      changed: results.filter((item) => item.status === 'changed').length,
      unchanged: results.filter((item) => item.status === 'unchanged').length,
      skipped: results.filter((item) => item.status === 'skipped').length,
      errors: results.filter((item) => item.status === 'error').length,
    },
    results,
  }
}
