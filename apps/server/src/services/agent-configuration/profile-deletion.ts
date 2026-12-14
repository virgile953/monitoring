import {
  agentConfigurationMachines,
  agentConfigurationProfiles,
  agentConfigurationRevisions,
} from '@monitoring/database'
import type { MonitoringConfigPatch } from '@monitoring/protocol'
import { MONITORING_CONFIG_SCHEMA_VERSION } from '@monitoring/protocol'
import { eq } from 'drizzle-orm'
import { AgentConfigurationError, conflict } from './common.ts'
import { mergePatches } from './resolver.ts'
import type { AgentConfigurationService } from './service.ts'
import type { ActorContext, MachinePlan } from './types.ts'

export function deleteProfile(
  ctx: AgentConfigurationService,
  profileId: string,
  input: {
    strategy?: 'reassign' | 'global' | 'keep-as-overrides'
    targetProfileId?: string | null
    expectedVersion?: number
  },
  actor: ActorContext,
): {
  deleted: boolean
  strategy: string
  results: Array<{ machineId: string; status: string; revision?: number | null }>
  summary: { reassigned: number; changed: number; unchanged: number }
} {
  const existing = ctx.getProfileRow(profileId)
  if (!existing) throw new AgentConfigurationError(404, 'profile_not_found', 'Profile not found')
  ctx.requireExpectedVersion(
    input.expectedVersion,
    existing.version,
    'Profile changed by another request. Refresh and review your changes.',
  )
  const impact = ctx.deletionImpact(profileId)
  if (impact.assignedCount > 0 && !input.strategy) {
    conflict(
      'profile_in_use',
      'This profile is assigned to machines. Choose how to reassign them before deleting.',
      {
        assignedCount: impact.assignedCount,
        machines: impact.machines,
        options: impact.options,
      },
    )
  }
  const strategy = input.strategy ?? 'global'
  if (strategy === 'reassign') {
    if (!input.targetProfileId || input.targetProfileId === profileId) {
      throw new AgentConfigurationError(
        400,
        'invalid_reassignment',
        'A different target profile is required',
      )
    }
    if (!ctx.getProfileRow(input.targetProfileId)) {
      throw new AgentConfigurationError(
        400,
        'invalid_reassignment',
        'The target profile does not exist',
      )
    }
  }
  const assignedRows = ctx.db
    .select()
    .from(agentConfigurationMachines)
    .where(eq(agentConfigurationMachines.profileId, profileId))
    .all()
  const plans: Array<{
    plan: MachinePlan
    proposedProfileId: string | null
    proposedOverrides: MonitoringConfigPatch
  }> = []
  for (const row of assignedRows) {
    if (row.mode !== 'managed') {
      plans.push({
        plan: ctx.planMachine(
          row.machineId,
          { mode: 'local' },
          { source: 'profile', action: 'profile.delete' },
        ),
        proposedProfileId: null,
        proposedOverrides: {},
      })
      continue
    }
    if (strategy === 'reassign') {
      const plan = ctx.planMachine(
        row.machineId,
        { profileId: input.targetProfileId, expectedVersion: row.version },
        { source: 'profile', action: 'profile.delete' },
      )
      plans.push({
        plan,
        proposedProfileId: input.targetProfileId!,
        proposedOverrides: plan.proposedOverrides,
      })
    } else if (strategy === 'keep-as-overrides') {
      const overrides = mergePatches(
        existing.settings as MonitoringConfigPatch,
        row.overrides as MonitoringConfigPatch,
      )
      const plan = ctx.planMachine(
        row.machineId,
        { profileId: null, overrides, expectedVersion: row.version },
        { source: 'profile', action: 'profile.delete' },
      )
      plans.push({ plan, proposedProfileId: null, proposedOverrides: overrides })
    } else {
      const plan = ctx.planMachine(
        row.machineId,
        { profileId: null, expectedVersion: row.version },
        { source: 'profile', action: 'profile.delete' },
      )
      plans.push({ plan, proposedProfileId: null, proposedOverrides: plan.proposedOverrides })
    }
  }
  const now = Date.now()
  const changedIds: string[] = []
  const results: Array<{ machineId: string; status: string; revision?: number | null }> = []
  ctx.sqlite.transaction(() => {
    ctx.db
      .delete(agentConfigurationProfiles)
      .where(eq(agentConfigurationProfiles.id, profileId))
      .run()
    for (const { plan, proposedProfileId, proposedOverrides } of plans) {
      if (plan.validationIssues.length > 0) {
        results.push({ machineId: plan.machine.id, status: 'error' })
        continue
      }
      const fresh = ctx.rawState(plan.machine.id)
      if (!fresh) continue
      if (!plan.revisionNeeded) {
        if (
          fresh.profileId !== proposedProfileId ||
          JSON.stringify(fresh.overrides) !== JSON.stringify(proposedOverrides)
        ) {
          ctx.db
            .update(agentConfigurationMachines)
            .set({
              profileId: proposedProfileId,
              overrides: proposedOverrides,
              version: fresh.version + 1,
              updatedAt: now,
              updatedBy: actor.id,
            })
            .where(eq(agentConfigurationMachines.machineId, plan.machine.id))
            .run()
          results.push({ machineId: plan.machine.id, status: 'reassigned' })
        } else {
          results.push({ machineId: plan.machine.id, status: 'unchanged' })
        }
        continue
      }
      const revision = fresh.desiredRevision + 1
      ctx.db
        .update(agentConfigurationMachines)
        .set({
          mode: 'managed',
          profileId: proposedProfileId,
          overrides: proposedOverrides,
          version: fresh.version + 1,
          desiredRevision: revision,
          desiredDigest: plan.proposedDigest,
          desiredConfig: plan.proposedConfig,
          deliveryStatus: plan.supports ? 'pending' : 'unsupported',
          retryCount: 0,
          nextRetryAt: null,
          lastFailureCode: null,
          lastFailureRevision: null,
          lastFailureAt: null,
          updatedAt: now,
          updatedBy: actor.id,
        })
        .where(eq(agentConfigurationMachines.machineId, plan.machine.id))
        .run()
      ctx.db
        .insert(agentConfigurationRevisions)
        .values({
          machineId: plan.machine.id,
          revision,
          generation: fresh.generation,
          mode: 'managed',
          digest: plan.proposedDigest as string,
          schemaVersion: MONITORING_CONFIG_SCHEMA_VERSION,
          effectiveConfig: plan.proposedConfig,
          previousRevision: fresh.desiredRevision > 0 ? fresh.desiredRevision : null,
          previousDigest: fresh.desiredDigest,
          source: 'profile',
          action: 'profile.delete',
          actorType: actor.type ?? 'user',
          actorId: actor.id,
          profileId: proposedProfileId,
          reason: `Deleted profile "${existing.name}" (${strategy})`,
          createdAt: now,
        })
        .run()
      changedIds.push(plan.machine.id)
      results.push({ machineId: plan.machine.id, status: 'changed', revision })
    }
  })()
  for (const machineId of changedIds) {
    ctx.emitChange(machineId, 'desired', 'pending', ctx.rawState(machineId)?.desiredRevision ?? 0)
    ctx.delivery.publishMachine(machineId, now)
  }
  ctx.bus.emit('agent.configuration.summary.changed', { machineId: null })
  return {
    deleted: true,
    strategy,
    results,
    summary: {
      reassigned: assignedRows.length,
      changed: results.filter((item) => item.status === 'changed').length,
      unchanged: results.filter(
        (item) => item.status === 'unchanged' || item.status === 'reassigned',
      ).length,
    },
  }
}
