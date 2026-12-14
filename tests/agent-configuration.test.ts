import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import {
  AgentConfigurationError,
  effectiveAvailabilityWindows,
} from '../apps/server/src/services/agent-configuration/common.ts'
import {
  builtinMonitoringConfig,
  configDigest,
  diffMonitoringConfigs,
  localSnapshotDigest,
  mergePatches,
  resetPatchFields,
  resolveMonitoringConfig,
  validateConfigPatch,
} from '../apps/server/src/services/agent-configuration/resolver.ts'
import { AvailabilityService } from '../apps/server/src/services/availability.ts'
import { machines } from '../packages/database/src/index.ts'
import {
  type ConfigAppliedMessage,
  ConfigAppliedMessageSchema,
  MONITORING_CONFIG_CAPABILITY,
  type MonitoringConfigSnapshot,
  monitoringDigestPayload,
} from '../packages/protocol/src/index.ts'
import { createTestContext, enrollMachine, type TestContext } from './helpers.ts'

function actor() {
  return { id: 'user-admin', ip: '127.0.0.1', type: 'user' as const }
}

async function supportingMachine(context: TestContext, name = 'host') {
  const enrolled = enrollMachine(context)
  const machineId = enrolled.machineId
  context.services.db
    .update(machines)
    .set({
      capabilities: [
        'commands',
        'latency',
        'speedtest',
        'speedtest-fallback',
        'wol-relay',
        MONITORING_CONFIG_CAPABILITY,
      ],
      hostname: name,
      status: 'online',
    })
    .where(eq(machines.id, machineId))
    .run()
  return machineId
}

function previewOverrides(overrides: Record<string, unknown>) {
  return {
    mode: 'managed' as const,
    overrides,
  }
}

async function makeMachineManaged(
  context: TestContext,
  machineId: string,
  overrides: Record<string, unknown> = {
    enabledCollectors: ['cpu', 'memory'],
    intervals: { cpu: 10000 },
  },
) {
  const service = context.services.agentConfiguration
  const current = service.getMachineConfiguration(machineId)
  const proposal = previewOverrides(overrides)
  const preview = service.previewMachine(machineId, proposal)
  expect(preview.preview.validationIssues).toEqual([])
  const result = service.updateMachineConfiguration(
    machineId,
    {
      ...proposal,
      expectedVersion: current.version,
      previewFingerprint: preview.fingerprint,
      reason: 'test centralize',
    },
    actor(),
  )
  return result
}

describe('agent configuration resolver', () => {
  test('built-in defaults, provenance and deterministic digest', () => {
    const builtin = builtinMonitoringConfig()
    expect(builtin.enabledCollectors.length).toBe(13)
    expect(builtin.intervals.heartbeat).toBe(10000)
    expect(builtin.intervals.cpu).toBe(5000)
    const resolved = resolveMonitoringConfig({
      global: { intervals: { cpu: 7000 }, monitoredServices: ['ssh.service'] },
      profile: { enabledCollectors: ['cpu'], intervals: { memory: 9000 } },
      machine: { enabledCollectors: [], monitoredServices: [] },
    })
    expect(resolved.config.intervals.cpu).toBe(7000)
    expect(resolved.config.intervals.memory).toBe(9000)
    expect(resolved.origins['intervals.cpu']).toBe('global')
    expect(resolved.origins['intervals.memory']).toBe('profile')
    expect(resolved.origins.enabledCollectors).toBe('machine')
    // Explicit empty array replaces inherited values rather than extending.
    expect(resolved.config.monitoredServices).toEqual([])
    expect(resolved.origins.monitoredServices).toBe('machine')
    expect(resolved.config.enabledCollectors).toEqual([])
    const first = configDigest('managed', resolved.config)
    const second = configDigest('managed', {
      ...resolved.config,
      enabledCollectors: [...resolved.config.enabledCollectors].reverse(),
    })
    expect(first).toBe(second)
    expect(first).not.toBe(localSnapshotDigest())
    expect(monitoringDigestPayload('local', null)).toBe('{"config":null,"mode":"local"}')
  })

  test('explicit reset removes patch fields while preserving others', () => {
    const patch = {
      intervals: { cpu: 8000, memory: 9000 },
      enabledCollectors: ['cpu'],
      monitoredServices: ['ssh.service'],
    }
    const reset = resetPatchFields(patch, ['intervals.cpu', 'monitoredServices'])
    expect(reset).toEqual({ intervals: { memory: 9000 }, enabledCollectors: ['cpu'] })
    expect(mergePatches(patch, { intervals: { memory: 12000 }, monitoredServices: [] })).toEqual({
      intervals: { cpu: 8000, memory: 12000 },
      enabledCollectors: ['cpu'],
      monitoredServices: [],
    })
  })

  test('validation rejects boundary violations without clamping', () => {
    expect(validateConfigPatch({ intervals: { cpu: 1999 } }).ok).toBe(false)
    expect(validateConfigPatch({ intervals: { heartbeat: 60001 } }).ok).toBe(false)
    expect(validateConfigPatch({ enabledCollectors: ['unknown'] }).ok).toBe(false)
    expect(validateConfigPatch({ enabledCollectors: ['cpu', 'cpu'] }).ok).toBe(false)
    expect(validateConfigPatch({ monitoredServices: [' ssh.service'] }).ok).toBe(false)
    expect(validateConfigPatch({ extra: true }).ok).toBe(false)
    expect(validateConfigPatch({ intervals: { cpu: 2000 } }).ok).toBe(true)
    const before = builtinMonitoringConfig()
    const after = resolveMonitoringConfig({ global: { enabledCollectors: [] } }).config
    expect(
      diffMonitoringConfigs(before, after).some((item) => item.field === 'enabledCollectors'),
    ).toBe(true)
  })
})

describe('agent configuration service lifecycle', () => {
  test('centralizes with preview, publishes snapshot, applies ack, restores local and keeps history', async () => {
    const context = createTestContext()
    try {
      const machineId = await supportingMachine(context)
      const service = context.services.agentConfiguration
      const sent: Array<{ machineId: string; snapshot: MonitoringConfigSnapshot }> = []
      service.setPublisher((id, snapshot) => {
        sent.push({ machineId: id, snapshot })
        return true
      })

      const initial = service.getMachineConfiguration(machineId)
      expect(initial.ownership).toBe('local')
      expect(initial.supportsManagement).toBe(true)
      expect(initial.desiredRevision).toBe(0)

      const preview = service.previewMachine(
        machineId,
        previewOverrides({
          enabledCollectors: ['cpu', 'memory'],
          intervals: { cpu: 15000 },
          monitoredServices: ['ssh.service'],
        }),
      )
      expect(preview.preview.changed).toBe(true)
      expect(preview.preview.ownershipChange).toEqual({ from: 'local', to: 'managed' })
      expect(preview.preview.proposedConfig?.intervals.cpu).toBe(15000)
      expect(preview.preview.proposedConfig?.monitoredServices).toEqual(['ssh.service'])
      expect(preview.preview.changed).toBe(true)
      expect(preview.fingerprint).toMatch(/^[0-9a-f]{64}$/)

      // Stale preview fingerprint is rejected with a conflict and no mutation.
      expect(() =>
        service.updateMachineConfiguration(
          machineId,
          {
            mode: 'managed',
            overrides: { intervals: { cpu: 16000 } },
            expectedVersion: initial.version,
            previewFingerprint: preview.fingerprint,
          },
          actor(),
        ),
      ).toThrow(AgentConfigurationError)

      const applied = service.updateMachineConfiguration(
        machineId,
        {
          mode: 'managed',
          overrides: {
            enabledCollectors: ['cpu', 'memory'],
            intervals: { cpu: 15000 },
            monitoredServices: ['ssh.service'],
          },
          expectedVersion: initial.version,
          previewFingerprint: preview.fingerprint,
          reason: 'centralize',
        },
        actor(),
      )
      expect(applied.changed).toBe(true)
      expect(applied.configuration.ownership).toBe('managed')
      const desiredRevision = applied.configuration.desiredRevision
      const generation = applied.configuration.generation
      expect(desiredRevision).toBeGreaterThanOrEqual(1)
      expect(sent.length).toBe(1)
      expect(sent[0]?.snapshot.mode).toBe('managed')
      expect(sent[0]?.snapshot.revision).toBe(desiredRevision)
      expect(sent[0]?.snapshot.generation).toBe(generation)
      expect(sent[0]?.snapshot.config?.intervals.cpu).toBe(15000)
      expect(applied.configuration.deliveryStatus).toBe('awaiting-ack')

      const snapshot = sent[0]!.snapshot
      const ack: ConfigAppliedMessage = {
        type: 'config_applied',
        seq: 10,
        bootId: 'boot-test',
        sessionId: 'session-test',
        schemaVersion: 1,
        revision: snapshot.revision,
        generation: snapshot.generation,
        digest: snapshot.digest,
        appliedAt: Date.now(),
        status: 'applied',
        reasonCode: 'applied',
        limitations: [],
        effectiveConfig: snapshot.config,
        supportedCollectors: builtinMonitoringConfig().enabledCollectors,
        activeCollectors: ['cpu', 'memory'],
      }
      expect(ConfigAppliedMessageSchema.safeParse(ack).success).toBe(true)
      const ackResult = service.delivery.handleAck(machineId, ack, Date.now())
      expect(ackResult.accepted).toBe(true)
      const synced = service.getMachineConfiguration(machineId)
      expect(synced.deliveryStatus).toBe('synchronized')
      expect(synced.appliedRevision).toBe(desiredRevision)
      expect(synced.appliedDigest).toBe(snapshot.digest)
      expect(synced.reported.activeCollectors).toEqual(['cpu', 'memory'])
      // Duplicate ack is idempotent and does not create revisions.
      const historyBefore = service.listRevisions(machineId)
      service.delivery.handleAck(machineId, { ...ack, seq: 11 }, Date.now())
      expect(service.listRevisions(machineId).total).toBe(historyBefore.total)

      const previewLocal = service.previewMachine(machineId, { mode: 'local' })
      expect(previewLocal.preview.ownershipChange).toEqual({ from: 'managed', to: 'local' })
      const localApplied = service.updateMachineConfiguration(
        machineId,
        {
          mode: 'local',
          expectedVersion: previewLocal.preview.expectedVersion,
          previewFingerprint: previewLocal.fingerprint,
          reason: 'return to local',
        },
        actor(),
      )
      expect(localApplied.changed).toBe(true)
      expect(localApplied.configuration.ownership).toBe('local')
      expect(sent.length).toBe(2)
      expect(sent[1]?.snapshot.mode).toBe('local')
      expect(sent[1]?.snapshot.config).toBeNull()
      const localSnapshot = sent[1]!.snapshot
      service.delivery.handleAck(
        machineId,
        {
          ...ack,
          seq: 12,
          revision: localSnapshot.revision,
          generation: localSnapshot.generation,
          digest: localSnapshot.digest,
          effectiveConfig: null,
        },
        Date.now(),
      )
      const localConfig = service.getMachineConfiguration(machineId)
      expect(localConfig.deliveryStatus).toBe('local')
      expect(localConfig.desiredConfig).toBeNull()
      expect(localConfig.appliedConfig).toBeNull()

      const revisions = service.listRevisions(machineId, { limit: 10 })
      expect(revisions.items.length).toBeGreaterThanOrEqual(2)
      expect(revisions.items[0]?.revision).toBeGreaterThan(desiredRevision)
      const detail = service.getRevision(machineId, desiredRevision)
      expect(detail.mode).toBe('managed')
      expect(detail.effectiveConfig?.intervals.cpu).toBe(15000)
    } finally {
      context.close()
    }
  })

  test('rejected ack retains last working config and does not auto retry', async () => {
    const context = createTestContext()
    try {
      const machineId = await supportingMachine(context)
      const service = context.services.agentConfiguration
      const sent: MonitoringConfigSnapshot[] = []
      service.setPublisher((_id, snapshot) => {
        sent.push(snapshot)
        return true
      })
      await makeMachineManaged(context, machineId)
      const firstSnapshot = sent[0]!
      service.delivery.handleAck(
        machineId,
        {
          type: 'config_applied',
          seq: 1,
          bootId: 'boot',
          sessionId: 'session-test',
          schemaVersion: 1,
          revision: firstSnapshot.revision,
          generation: firstSnapshot.generation,
          digest: firstSnapshot.digest,
          appliedAt: Date.now(),
          status: 'applied',
          reasonCode: 'applied',
          limitations: [],
          effectiveConfig: firstSnapshot.config,
        },
        Date.now(),
      )
      const current = service.getMachineConfiguration(machineId)
      const preview = service.previewMachine(machineId, {
        overrides: { intervals: { cpu: 20000 } },
        expectedVersion: current.version,
      })
      const second = service.updateMachineConfiguration(
        machineId,
        {
          overrides: { intervals: { cpu: 20000 } },
          expectedVersion: current.version,
          previewFingerprint: preview.fingerprint,
        },
        actor(),
      )
      const secondSnapshot = sent.at(-1)!
      const rejectedAt = Date.now()
      service.delivery.handleAck(
        machineId,
        {
          type: 'config_applied',
          seq: 2,
          bootId: 'boot',
          sessionId: 'session-test',
          schemaVersion: 1,
          revision: secondSnapshot.revision,
          generation: secondSnapshot.generation,
          digest: secondSnapshot.digest,
          appliedAt: rejectedAt,
          status: 'rejected',
          reasonCode: 'invalid_interval',
        },
        rejectedAt,
      )
      const rejected = service.getMachineConfiguration(machineId)
      expect(rejected.deliveryStatus).toBe('rejected')
      expect(rejected.lastFailureCode).toBe('invalid_interval')
      expect(rejected.appliedRevision).toBe(firstSnapshot.revision)
      expect(rejected.appliedConfig?.intervals.cpu).toBe(10000)
      const sentCount = sent.length
      service.delivery.tick(rejectedAt + 1_000_000)
      expect(sent.length).toBe(sentCount)
      expect(service.getMachineConfiguration(machineId).deliveryStatus).toBe('rejected')

      // Rollback creates a new revision; it never reuses old revision numbers.
      const rollbackPreview = service.previewRollback(machineId, firstSnapshot.revision)
      const rollback = service.rollbackMachine(
        machineId,
        {
          revision: firstSnapshot.revision,
          expectedVersion: rejected.version,
          previewFingerprint: rollbackPreview.fingerprint,
          reason: 'revert',
        },
        actor(),
      )
      expect(rollback.changed).toBe(true)
      expect(rollback.configuration.desiredRevision).toBeGreaterThan(
        second.configuration.desiredRevision,
      )
      expect(rollback.configuration.resolvedConfig.intervals.cpu).toBe(10000)
    } finally {
      context.close()
    }
  })
})

describe('agent configuration inheritance, profiles and bulk', () => {
  test('global defaults and profiles propagate deterministically; metadata edits do not create revisions', async () => {
    const context = createTestContext()
    try {
      const machineId = await supportingMachine(context)
      const service = context.services.agentConfiguration
      await makeMachineManaged(context, machineId, { monitoredServices: ['ssh.service'] })

      const defaults = service.getDefaults()
      const profile = service.createProfile(
        {
          name: 'Standard server',
          description: 'baseline',
          settings: { intervals: { cpu: 12000 }, enabledCollectors: ['cpu', 'memory', 'network'] },
        },
        actor(),
      )
      expect(profile.version).toBe(1)
      expect(service.listProfiles().find((item) => item.id === profile.id)?.inUseCount).toBe(0)

      const current = service.getMachineConfiguration(machineId)
      const assignPreview = service.previewMachine(machineId, {
        profileId: profile.id,
        expectedVersion: current.version,
      })
      const assigned = service.updateMachineConfiguration(
        machineId,
        {
          profileId: profile.id,
          expectedVersion: current.version,
          previewFingerprint: assignPreview.fingerprint,
        },
        actor(),
      )
      expect(assigned.configuration.profileName).toBe('Standard server')
      expect(assigned.configuration.resolvedConfig.intervals.cpu).toBe(12000)
      expect(assigned.configuration.overrides).toEqual({ monitoredServices: ['ssh.service'] })
      expect(service.getMachineConfiguration(machineId).origins['intervals.cpu']).toBe('profile')
      expect(service.getMachineConfiguration(machineId).origins.monitoredServices).toBe('machine')

      const revisionsBeforeMeta = service.listRevisions(machineId).total
      const metaUpdate = service.updateProfile(
        profile.id,
        {
          name: 'Standard server renamed',
          description: 'renamed only',
          expectedVersion: profile.version,
        },
        actor(),
      )
      expect(metaUpdate.profile.version).toBe(profile.version + 1)
      expect(service.listRevisions(machineId).total).toBe(revisionsBeforeMeta)

      const globalPreview = service.previewGlobal({
        settings: { intervals: { memory: 14000 } },
      })
      expect(globalPreview.summary.changed).toBeGreaterThanOrEqual(1)
      const globalUpdate = service.updateGlobalDefaults(
        {
          settings: { intervals: { memory: 14000 } },
          expectedVersion: defaults.version,
          previewFingerprint: globalPreview.fingerprint,
          reason: 'global tuning',
        },
        actor(),
      )
      expect(globalUpdate.summary.changed).toBeGreaterThanOrEqual(1)
      const afterGlobal = service.getMachineConfiguration(machineId)
      expect(afterGlobal.resolvedConfig.intervals.memory).toBe(14000)
      expect(afterGlobal.origins['intervals.memory']).toBe('global')

      const settingsPreview = service.previewProfile(profile.id, {
        settings: { intervals: { cpu: 13000 } },
      })
      expect(settingsPreview.summary.changed).toBeGreaterThanOrEqual(1)
      const settingsUpdate = service.updateProfile(
        profile.id,
        {
          settings: { intervals: { cpu: 13000 } },
          expectedVersion: metaUpdate.profile.version,
          previewFingerprint: settingsPreview.fingerprint,
        },
        actor(),
      )
      expect(settingsUpdate.profile.version).toBeGreaterThan(metaUpdate.profile.version)
      expect(service.getMachineConfiguration(machineId).resolvedConfig.intervals.cpu).toBe(13000)
      expect(service.listRevisions(machineId).total).toBeGreaterThan(revisionsBeforeMeta)

      const duplicate = service.duplicateProfile(profile.id, { name: 'Copy' }, actor())
      expect(duplicate.settings.intervals?.cpu).toBe(13000)
      expect(() => service.createProfile({ name: 'Copy' }, actor())).toThrow(
        AgentConfigurationError,
      )

      const impact = service.deletionImpact(profile.id)
      expect(impact.assignedCount).toBe(1)
      expect(impact.options).toContain('keep-as-overrides')
      expect(() =>
        service.deleteProfile(profile.id, { expectedVersion: settingsUpdate.version }, actor()),
      ).toThrow(AgentConfigurationError)
      const deleted = service.deleteProfile(
        profile.id,
        {
          strategy: 'keep-as-overrides',
          expectedVersion: settingsUpdate.profile.version,
        },
        actor(),
      )
      expect(deleted.deleted).toBe(true)
      const afterDelete = service.getMachineConfiguration(machineId)
      expect(afterDelete.profileId).toBeNull()
      // Profile values become explicit overrides while previous machine overrides win.
      expect(afterDelete.resolvedConfig.intervals.cpu).toBe(13000)
      expect(afterDelete.resolvedConfig.monitoredServices).toEqual(['ssh.service'])
    } finally {
      context.close()
    }
  })

  test('bulk preview/apply validates per machine and reports partial results', async () => {
    const context = createTestContext()
    try {
      const first = await supportingMachine(context, 'first')
      const second = await supportingMachine(context, 'second')
      const legacyEnroll = enrollMachine(context)
      const legacyId = legacyEnroll.machineId
      const service = context.services.agentConfiguration

      const preview = service.previewBulk({
        machineIds: [first, second, legacyId, 'missing-machine'],
        action: { type: 'set-mode', mode: 'managed' },
      })
      const byId = new Map(preview.results.map((item) => [item.machineId, item]))
      expect(byId.get(first)?.status).toBe('changed')
      expect(byId.get(second)?.status).toBe('changed')
      expect(byId.get('missing-machine')?.status).toBe('error')
      expect(preview.summary.total).toBe(4)

      const applied = service.applyBulk(
        {
          machineIds: [first, second, legacyId, 'missing-machine'],
          action: { type: 'set-mode', mode: 'managed' },
          previewFingerprint: preview.fingerprint,
        },
        actor(),
      )
      expect(applied.summary.changed).toBe(2)
      expect(applied.summary.errors).toBeGreaterThanOrEqual(1)
      expect(service.getMachineConfiguration(first).ownership).toBe('managed')
      expect(service.getMachineConfiguration(second).ownership).toBe('managed')
      expect(service.getMachineConfiguration(legacyId).ownership).toBe('local')

      const profile = service.createProfile(
        { name: 'Bulk profile', settings: { intervals: { cpu: 11000 } } },
        actor(),
      )
      const assignPreview = service.previewBulk({
        machineIds: [first, second],
        action: { type: 'assign-profile', profileId: profile.id },
      })
      expect(assignPreview.summary.changed).toBeGreaterThanOrEqual(2)
      const assigned = service.applyBulk(
        {
          machineIds: [first, second],
          action: { type: 'assign-profile', profileId: profile.id },
          previewFingerprint: assignPreview.fingerprint,
        },
        actor(),
      )
      expect(assigned.summary.errors).toBe(0)
      expect(service.getMachineConfiguration(first).profileId).toBe(profile.id)
      expect(service.getMachineConfiguration(second).profileId).toBe(profile.id)
      // Repeating the same bulk action is idempotent: unchanged, no duplicate revisions.
      const beforeRevision = service.getMachineConfiguration(first).desiredRevision
      const repeatPreview = service.previewBulk({
        machineIds: [first, second],
        action: { type: 'assign-profile', profileId: profile.id },
      })
      service.applyBulk(
        {
          machineIds: [first, second],
          action: { type: 'assign-profile', profileId: profile.id },
          previewFingerprint: repeatPreview.fingerprint,
        },
        actor(),
      )
      expect(service.getMachineConfiguration(first).desiredRevision).toBe(beforeRevision)
    } finally {
      context.close()
    }
  })

  test('bulk enable-collector adds docker only where desired and handles unsupported targets', async () => {
    const context = createTestContext()
    try {
      const missingDocker = await supportingMachine(context, 'missing-docker')
      const alreadyDocker = await supportingMachine(context, 'already-docker')
      const localCapable = await supportingMachine(context, 'local-capable')
      const legacy = enrollMachine(context).machineId
      const service = context.services.agentConfiguration

      await makeMachineManaged(context, missingDocker)
      await makeMachineManaged(context, alreadyDocker)
      // Make the first machine explicitly disable docker in desired overrides.
      const withoutDockerConfig = service.getMachineConfiguration(missingDocker)
      const removePreview = service.previewMachine(missingDocker, {
        overrides: { enabledCollectors: ['cpu', 'memory'] },
        expectedVersion: withoutDockerConfig.version,
      })
      service.updateMachineConfiguration(
        missingDocker,
        {
          overrides: { enabledCollectors: ['cpu', 'memory'] },
          expectedVersion: withoutDockerConfig.version,
          previewFingerprint: removePreview.fingerprint,
        },
        actor(),
      )
      // The second managed machine already has docker in its desired configuration.
      const secondConfig = service.getMachineConfiguration(alreadyDocker)
      const withDockerPreview = service.previewMachine(alreadyDocker, {
        overrides: { enabledCollectors: ['cpu', 'memory', 'docker'] },
        expectedVersion: secondConfig.version,
      })
      service.updateMachineConfiguration(
        alreadyDocker,
        {
          overrides: { enabledCollectors: ['cpu', 'memory', 'docker'] },
          expectedVersion: secondConfig.version,
          previewFingerprint: withDockerPreview.fingerprint,
        },
        actor(),
      )
      expect(
        service.getMachineConfiguration(alreadyDocker).resolvedConfig.enabledCollectors,
      ).toContain('docker')

      const action = { type: 'enable-collector' as const, collector: 'docker' }
      const preview = service.previewBulk({
        machineIds: [missingDocker, alreadyDocker, localCapable, legacy, 'missing-machine'],
        action,
      })
      const byId = new Map(preview.results.map((item) => [item.machineId, item]))
      expect(byId.get(missingDocker)?.status).toBe('changed')
      expect(byId.get(missingDocker)?.preview.proposedConfig?.enabledCollectors).toContain('docker')
      expect(byId.get(alreadyDocker)?.status).toBe('unchanged')
      expect(byId.get(localCapable)?.status).toBe('error')
      expect(byId.get(localCapable)?.code).toBe('ownership_transition_required')
      expect(byId.get(legacy)?.status).toBe('error')
      expect(byId.get(legacy)?.code).toBe('unsupported_agent')
      expect(byId.get('missing-machine')?.code).toBe('machine_not_found')
      expect(preview.summary.changed).toBe(1)

      const revisionBefore = service.getMachineConfiguration(missingDocker).desiredRevision
      const applied = service.applyBulk(
        {
          machineIds: [missingDocker, alreadyDocker, localCapable, legacy, 'missing-machine'],
          action,
          previewFingerprint: preview.fingerprint,
        },
        actor(),
      )
      expect(applied.summary.changed).toBe(1)
      const after = service.getMachineConfiguration(missingDocker)
      expect(after.resolvedConfig.enabledCollectors).toContain('docker')
      expect(after.desiredRevision).toBe(revisionBefore + 1)

      // Repeat is idempotent and leaves revision unchanged.
      const repeat = service.previewBulk({ machineIds: [missingDocker], action })
      expect(repeat.results[0]?.status).toBe('unchanged')
      service.applyBulk(
        { machineIds: [missingDocker], action, previewFingerprint: repeat.fingerprint },
        actor(),
      )
      expect(service.getMachineConfiguration(missingDocker).desiredRevision).toBe(
        revisionBefore + 1,
      )

      expect(() =>
        service.previewBulk({
          machineIds: [missingDocker],
          action: { type: 'enable-collector', collector: 'not-a-collector' },
        }),
      ).toThrow(AgentConfigurationError)
    } finally {
      context.close()
    }
  })
})

describe('agent configuration delivery determinism', () => {
  test('reconnect sends only latest snapshot and ignores stale acks', async () => {
    const context = createTestContext()
    try {
      const machineId = await supportingMachine(context)
      const service = context.services.agentConfiguration
      const sent: MonitoringConfigSnapshot[] = []
      // No publisher: desired revisions persist as pending-reconnect.
      service.setPublisher(null)
      const first = await makeMachineManaged(context, machineId)
      const version1 = first.configuration.version
      const preview2 = service.previewMachine(machineId, {
        overrides: { intervals: { cpu: 17000 } },
        expectedVersion: version1,
      })
      service.updateMachineConfiguration(
        machineId,
        {
          overrides: { intervals: { cpu: 17000 } },
          expectedVersion: version1,
          previewFingerprint: preview2.fingerprint,
        },
        actor(),
      )
      const beforeReconnect = service.getMachineConfiguration(machineId)
      expect(beforeReconnect.deliveryStatus).toBe('pending-reconnect')
      expect(beforeReconnect.desiredRevision).toBeGreaterThanOrEqual(2)

      service.setPublisher((_id, snapshot) => {
        sent.push(snapshot)
        return true
      })
      const hello = service.delivery.prepareHello(
        machineId,
        [MONITORING_CONFIG_CAPABILITY],
        Date.now(),
      )
      expect(hello).toBeDefined()
      expect(hello?.revision).toBe(beforeReconnect.desiredRevision)
      expect(hello?.config?.intervals.cpu).toBe(17000)
      service.delivery.confirmHello(machineId, hello!, true, Date.now())
      expect(service.getMachineConfiguration(machineId).deliveryStatus).toBe('awaiting-ack')
      expect(sent.length).toBe(0)

      // Ack for an older revision cannot mark the newer desired config synchronized.
      const stale = service.delivery.handleAck(
        machineId,
        {
          type: 'config_applied',
          seq: 1,
          bootId: 'boot',
          sessionId: 'session-test',
          schemaVersion: 1,
          revision: first.configuration.desiredRevision,
          generation: first.configuration.generation,
          digest: first.configuration.desiredDigest!,
          appliedAt: Date.now(),
          status: 'applied',
          reasonCode: 'applied',
          limitations: [],
          effectiveConfig: first.configuration.desiredConfig,
        },
        Date.now(),
      )
      expect(stale.accepted).toBe(false)
      expect(service.getMachineConfiguration(machineId).deliveryStatus).toBe('awaiting-ack')
      // Digest mismatch for the desired revision surfaces as an accurate
      // revision conflict instead of being ignored or claiming synchronization.
      const mismatch = service.delivery.handleAck(
        machineId,
        {
          type: 'config_applied',
          seq: 2,
          bootId: 'boot',
          sessionId: 'session-test',
          schemaVersion: 1,
          revision: hello!.revision,
          generation: hello!.generation,
          digest: '0'.repeat(64),
          appliedAt: Date.now(),
          status: 'applied',
          reasonCode: 'applied',
          limitations: [],
          effectiveConfig: hello!.config,
        },
        Date.now(),
      )
      expect(mismatch.accepted).toBe(false)
      const conflicted = service.getMachineConfiguration(machineId)
      expect(conflicted.deliveryStatus).toBe('out-of-sync')
      expect(conflicted.lastFailureCode).toBe('revision_conflict')
      const good = service.delivery.handleAck(
        machineId,
        {
          type: 'config_applied',
          seq: 3,
          bootId: 'boot',
          sessionId: 'session-test',
          schemaVersion: 1,
          revision: hello!.revision,
          generation: hello!.generation,
          digest: hello!.digest,
          appliedAt: Date.now(),
          status: 'limited',
          reasonCode: 'local_restriction',
          limitations: [{ code: 'collector_blocked_by_local_restriction', collector: 'docker' }],
          effectiveConfig: {
            ...hello!.config!,
            enabledCollectors: hello!.config!.enabledCollectors.filter((key) => key !== 'docker'),
          },
        },
        Date.now(),
      )
      expect(good.accepted).toBe(true)
      const limited = service.getMachineConfiguration(machineId)
      expect(limited.deliveryStatus).toBe('limited')
      expect(limited.reported.limitations[0]?.code).toBe('collector_blocked_by_local_restriction')
    } finally {
      context.close()
    }
  })

  test('bounded retry marks out-of-sync after attempts; agent-ahead is never overwritten automatically', async () => {
    const context = createTestContext()
    try {
      const machineId = await supportingMachine(context)
      const service = context.services.agentConfiguration
      let sends = 0
      service.setPublisher(() => {
        sends++
        return true
      })
      const first = await makeMachineManaged(context, machineId)
      const start = Date.now()
      // Advance the retry scanner through all bounded attempts.
      for (let index = 0; index < 8; index++) {
        service.delivery.tick(start + (index + 1) * 120_000)
      }
      const afterTimeout = service.getMachineConfiguration(machineId)
      expect(afterTimeout.deliveryStatus).toBe('out-of-sync')
      expect(afterTimeout.lastFailureCode).toBe('ack_timeout')
      expect(sends).toBeLessThanOrEqual(5)
      expect(sends).toBeGreaterThanOrEqual(2)

      // Agent ahead of restored database: ack newer revision same generation.
      const aheadRevision = afterTimeout.desiredRevision + 5
      const aheadDigest = 'a'.repeat(64)
      // Insert a fictional revision row so ack validation can match it.
      const sqlite = context.runtime.sqlite
      sqlite
        .query(
          `INSERT INTO agent_configuration_revisions
            (machine_id, revision, generation, mode, digest, schema_version, effective_config, source, action, actor_type, created_at)
           VALUES (?, ?, ?, 'managed', ?, 1, ?, 'test', 'test', 'system', ?)`,
        )
        .run(
          machineId,
          aheadRevision,
          afterTimeout.generation,
          aheadDigest,
          JSON.stringify(afterTimeout.desiredConfig),
          Date.now(),
        )
      service.delivery.handleAck(
        machineId,
        {
          type: 'config_applied',
          seq: 4,
          bootId: 'boot',
          sessionId: 'session-test',
          schemaVersion: 1,
          revision: aheadRevision,
          generation: afterTimeout.generation,
          digest: aheadDigest,
          appliedAt: Date.now(),
          status: 'applied',
          reasonCode: 'applied',
          limitations: [],
        },
        Date.now(),
      )
      const ahead = service.getMachineConfiguration(machineId)
      expect(ahead.deliveryStatus).toBe('out-of-sync')
      expect(ahead.lastFailureCode).toBe('agent_ahead_of_server')
      const hello = service.delivery.prepareHello(
        machineId,
        [MONITORING_CONFIG_CAPABILITY],
        Date.now(),
      )
      expect(hello).toBeUndefined()
      // Renewing the generation is the explicit operator recovery path.
      const renewed = service.retryMachine(
        machineId,
        {
          expectedVersion: ahead.version,
          renewGeneration: true,
          reason: 'recover after DB restore',
        },
        actor(),
      )
      expect(renewed.changed).toBe(true)
      expect(renewed.configuration.generation).not.toBe(ahead.generation)
      expect(renewed.configuration.deliveryStatus).toBe('awaiting-ack')
      expect(first.configuration.generation).toBe(afterTimeout.generation)
    } finally {
      context.close()
    }
  })

  test('duplicate, reconnect, and repeated rejection processing avoid redundant writes', async () => {
    const context = createTestContext()
    try {
      const machineId = await supportingMachine(context)
      const service = context.services.agentConfiguration
      service.setPublisher(() => true)
      const events: string[] = []
      const unsubscribe = context.services.bus.on('agent.configuration.changed', (event) => {
        events.push(`${event.change}:${event.machineId}`)
      })
      const managed = await makeMachineManaged(context, machineId)
      const config = managed.configuration.desiredConfig!
      const base = Date.now() + 5000
      const appliedAck = (seq: number, appliedAt: number) => ({
        type: 'config_applied' as const,
        seq,
        bootId: 'boot',
        sessionId: 'session-test',
        schemaVersion: 1,
        revision: managed.configuration.desiredRevision,
        generation: managed.configuration.generation,
        digest: managed.configuration.desiredDigest!,
        appliedAt,
        status: 'applied' as const,
        reasonCode: 'applied' as const,
        limitations: [],
        effectiveConfig: config,
        supportedCollectors: managed.configuration.reported.supportedCollectors ?? ['cpu'],
        activeCollectors: managed.configuration.reported.activeCollectors ?? ['cpu'],
      })
      const state = () =>
        context.runtime.sqlite
          .query(
            `SELECT updated_at, delivery_status, applied_at, last_ack_at, applied_revision
             FROM agent_configuration_machines WHERE machine_id = ?`,
          )
          .get(machineId) as {
          updated_at: number
          delivery_status: string
          applied_at: number | null
          last_ack_at: number | null
          applied_revision: number | null
        }

      const first = service.delivery.handleAck(machineId, appliedAck(1, base), base)
      expect(first.accepted).toBe(true)
      expect(first.duplicate).toBe(false)
      const afterApply = state()
      expect(afterApply.delivery_status).toBe('synchronized')
      expect(afterApply.updated_at).toBe(base)
      const eventsAfterApply = events.length

      const duplicate = service.delivery.handleAck(machineId, appliedAck(2, base + 500), base + 500)
      expect(duplicate.accepted).toBe(true)
      expect(duplicate.duplicate).toBe(true)
      expect(state()).toEqual(afterApply)
      expect(events.length).toBe(eventsAfterApply)

      const hello = service.delivery.prepareHello(
        machineId,
        [MONITORING_CONFIG_CAPABILITY],
        base + 700,
      )
      expect(hello?.revision).toBe(managed.configuration.desiredRevision)
      service.delivery.confirmHello(machineId, hello!, true, base + 700)
      expect(state()).toEqual(afterApply)
      expect(events.length).toBe(eventsAfterApply)

      const second = await supportingMachine(context)
      await makeMachineManaged(context, second)
      const rejectedAck = (seq: number, appliedAt: number) => ({
        type: 'config_applied' as const,
        seq,
        bootId: 'boot',
        sessionId: 'session-test',
        schemaVersion: 1,
        revision: service.getMachineConfiguration(second).desiredRevision,
        generation: service.getMachineConfiguration(second).generation,
        digest: service.getMachineConfiguration(second).desiredDigest!,
        appliedAt,
        status: 'rejected' as const,
        reasonCode: 'invalid_interval' as const,
        limitations: [],
      })
      const rejected = service.delivery.handleAck(second, rejectedAck(1, base), base)
      expect(rejected.accepted).toBe(true)
      const rejectedRow = context.runtime.sqlite
        .query(
          `SELECT updated_at, delivery_status, last_failure_code
           FROM agent_configuration_machines WHERE machine_id = ?`,
        )
        .get(second) as {
        updated_at: number
        delivery_status: string
        last_failure_code: string | null
      }
      expect(rejectedRow.delivery_status).toBe('rejected')
      expect(rejectedRow.updated_at).toBe(base)
      const eventsAfterReject = events.length
      const duplicateReject = service.delivery.handleAck(
        second,
        rejectedAck(2, base + 500),
        base + 500,
      )
      expect(duplicateReject.duplicate).toBe(true)
      expect(
        context.runtime.sqlite
          .query(
            `SELECT updated_at, delivery_status, last_failure_code
             FROM agent_configuration_machines WHERE machine_id = ?`,
          )
          .get(second),
      ).toEqual(rejectedRow)
      expect(events.length).toBe(eventsAfterReject)
      const rejectedHello = service.delivery.prepareHello(
        second,
        [MONITORING_CONFIG_CAPABILITY],
        base + 700,
      )
      expect(rejectedHello?.revision).toBe(service.getMachineConfiguration(second).desiredRevision)
      service.delivery.confirmHello(second, rejectedHello!, true, base + 700)
      expect(
        context.runtime.sqlite
          .query(
            `SELECT updated_at, delivery_status, last_failure_code
             FROM agent_configuration_machines WHERE machine_id = ?`,
          )
          .get(second),
      ).toEqual(rejectedRow)
      expect(events.length).toBe(eventsAfterReject)
      unsubscribe()
    } finally {
      context.close()
    }
  })

  test('agent-ahead is recognized without a local revision row and repeated reconnects are no-ops', async () => {
    const context = createTestContext()
    try {
      const machineId = await supportingMachine(context)
      const service = context.services.agentConfiguration
      service.setPublisher(() => true)
      const events: string[] = []
      const unsubscribe = context.services.bus.on('agent.configuration.changed', (event) => {
        events.push(`${event.change}:${event.machineId}`)
      })
      const managed = await makeMachineManaged(context, machineId)
      const base = Date.now() + 5000
      const aheadRevision = managed.configuration.desiredRevision + 7
      const aheadDigest = 'b'.repeat(64)
      const aheadAck = (seq: number, appliedAt: number) => ({
        type: 'config_applied' as const,
        seq,
        bootId: 'boot',
        sessionId: 'session-test',
        schemaVersion: 1,
        revision: aheadRevision,
        generation: managed.configuration.generation,
        digest: aheadDigest,
        appliedAt,
        status: 'applied' as const,
        reasonCode: 'applied' as const,
        limitations: [],
        effectiveConfig: managed.configuration.desiredConfig,
      })
      const state = () =>
        context.runtime.sqlite
          .query(
            `SELECT updated_at, delivery_status, last_failure_code, applied_revision, applied_digest
             FROM agent_configuration_machines WHERE machine_id = ?`,
          )
          .get(machineId) as {
          updated_at: number
          delivery_status: string
          last_failure_code: string | null
          applied_revision: number | null
          applied_digest: string | null
        }

      const result = service.delivery.handleAck(machineId, aheadAck(1, base), base)
      expect(result.accepted).toBe(true)
      expect(result.reason).toBe('agent_ahead_of_server')
      const aheadRow = state()
      expect(aheadRow.delivery_status).toBe('out-of-sync')
      expect(aheadRow.last_failure_code).toBe('agent_ahead_of_server')
      expect(aheadRow.applied_revision).toBe(aheadRevision)
      expect(aheadRow.applied_digest).toBe(aheadDigest)
      expect(aheadRow.updated_at).toBe(base)
      const eventsAfterAhead = events.length

      const duplicate = service.delivery.handleAck(machineId, aheadAck(2, base + 500), base + 500)
      expect(duplicate.reason).toBe('agent_ahead_of_server')
      expect(duplicate.duplicate).toBe(true)
      expect(state()).toEqual(aheadRow)
      expect(events.length).toBe(eventsAfterAhead)

      expect(
        service.delivery.prepareHello(machineId, [MONITORING_CONFIG_CAPABILITY], base + 700),
      ).toBeUndefined()
      expect(state()).toEqual(aheadRow)
      expect(events.length).toBe(eventsAfterAhead)
      expect(
        service.delivery.prepareHello(machineId, [MONITORING_CONFIG_CAPABILITY], base + 800),
      ).toBeUndefined()
      expect(state()).toEqual(aheadRow)
      unsubscribe()
    } finally {
      context.close()
    }
  })

  test('announcement observation surfaces a restored-server ownership discrepancy until an explicit decision', async () => {
    const context = createTestContext()
    try {
      const machineId = await supportingMachine(context)
      const service = context.services.agentConfiguration
      service.setPublisher(() => true)
      const events: string[] = []
      const unsubscribe = context.services.bus.on('agent.configuration.changed', (event) => {
        events.push(`${event.change}:${event.machineId}`)
      })
      const base = Date.now() + 5000
      const before = service.getMachineConfiguration(machineId)
      expect(before.ownership).toBe('local')
      expect(before.deliveryStatus).toBe('local')

      // Legacy announcements without the optional summary do not alter state.
      const eventCount = events.length
      service.delivery.observeActiveState(machineId, undefined, base)
      expect(service.getMachineConfiguration(machineId)).toEqual(before)
      expect(events.length).toBe(eventCount)

      const observed = {
        schemaVersion: 1 as const,
        mode: 'managed' as const,
        revision: 9,
        generation: 'agent-retained-generation',
        digest: 'c'.repeat(64),
      }
      service.delivery.observeActiveState(machineId, observed, base)
      const after = service.getMachineConfiguration(machineId)
      expect(after.ownership).toBe('local')
      expect(after.deliveryStatus).toBe('out-of-sync')
      expect(after.lastFailureCode).toBe('agent_ahead_of_server')
      expect(after.lastFailureRevision).toBe(9)
      expect(after.appliedRevision).toBe(9)
      expect(after.appliedDigest).toBe(observed.digest)
      expect(after.appliedReasonCode).toBe('observed_active_on_announce')
      expect(after.appliedConfig).toBeNull()
      expect(after.appliedAt).toBe(base)
      const eventsAfterObservation = events.length

      // Reconnect produces neither a local snapshot nor repeated writes.
      expect(
        service.delivery.prepareHello(machineId, [MONITORING_CONFIG_CAPABILITY], base + 100),
      ).toBeUndefined()
      service.delivery.observeActiveState(machineId, observed, base + 100)
      expect(service.getMachineConfiguration(machineId)).toEqual(after)
      expect(events.length).toBe(eventsAfterObservation)

      // An administrator explicitly resets the agent to its local config by
      // renewing the generation beyond the retained managed revision.
      const reset = service.retryMachine(
        machineId,
        {
          expectedVersion: after.version,
          renewGeneration: true,
          reason: 'agent retained managed overlay after database restore',
        },
        actor(),
      )
      expect(reset.changed).toBe(true)
      expect(reset.configuration.ownership).toBe('local')
      expect(reset.configuration.generation).not.toBe(after.generation)
      expect(reset.configuration.desiredRevision).toBe(10)
      expect(reset.configuration.desiredDigest).toBe(localSnapshotDigest())
      expect(reset.configuration.deliveryStatus).toBe('awaiting-ack')
      const snapshot = service.delivery.prepareHello(
        machineId,
        [MONITORING_CONFIG_CAPABILITY],
        base + 200,
      )
      expect(snapshot).toEqual({
        schemaVersion: 1,
        mode: 'local',
        revision: 10,
        generation: reset.configuration.generation,
        digest: localSnapshotDigest(),
        config: null,
      })
      unsubscribe()
    } finally {
      context.close()
    }
  })

  test('previews are server-expiring and mutations require optimistic versions', async () => {
    const context = createTestContext()
    try {
      const machineId = await supportingMachine(context)
      const service = context.services.agentConfiguration
      service.setPublisher(() => true)
      await makeMachineManaged(context, machineId)
      const current = service.getMachineConfiguration(machineId)
      const proposal = { overrides: { intervals: { cpu: 13000 } } }
      const preview = service.previewMachine(machineId, {
        ...proposal,
        expectedVersion: current.version,
      })
      const future = preview.generatedAt + 15 * 60_000 + 1
      service.previews.now = () => future
      expect(() =>
        service.updateMachineConfiguration(
          machineId,
          {
            ...proposal,
            expectedVersion: current.version,
            previewFingerprint: preview.fingerprint,
          },
          actor(),
        ),
      ).toThrow(/expired/i)
      try {
        service.updateMachineConfiguration(
          machineId,
          {
            ...proposal,
            expectedVersion: current.version,
            previewFingerprint: preview.fingerprint,
          },
          actor(),
        )
      } catch (error) {
        expect(error).toBeInstanceOf(AgentConfigurationError)
        expect((error as AgentConfigurationError).code).toBe('preview_expired')
      }
      // Omitted expectedVersion is rejected rather than silently bypassing
      // optimistic concurrency.
      service.previews.now = () => preview.generatedAt
      try {
        service.updateMachineConfiguration(machineId, proposal, actor())
        throw new Error('expected version_required')
      } catch (error) {
        expect(error).toBeInstanceOf(AgentConfigurationError)
        expect((error as AgentConfigurationError).code).toBe('version_required')
      }
      try {
        service.updateMachineConfiguration(
          machineId,
          { ...proposal, expectedVersion: current.version + 5 },
          actor(),
        )
        throw new Error('expected version_conflict')
      } catch (error) {
        expect(error).toBeInstanceOf(AgentConfigurationError)
        expect((error as AgentConfigurationError).code).toBe('version_conflict')
      }
      // Re-previewing after expiry succeeds with the same deterministic state
      // once a fresh preview is issued.
      const fresh = service.previewMachine(machineId, {
        ...proposal,
        expectedVersion: current.version,
      })
      const applied = service.updateMachineConfiguration(
        machineId,
        {
          ...proposal,
          expectedVersion: current.version,
          previewFingerprint: fresh.fingerprint,
        },
        actor(),
      )
      expect(applied.changed).toBe(true)

      const defaults = service.getDefaults()
      try {
        service.updateGlobalDefaults(
          { settings: { intervals: { memory: 12000 } }, expectedVersion: defaults.version },
          actor(),
        )
        throw new Error('expected preview_required')
      } catch (error) {
        expect(error).toBeInstanceOf(AgentConfigurationError)
        expect((error as AgentConfigurationError).code).toBe('preview_required')
      }
      const globalPreview = service.previewGlobal({ settings: { intervals: { memory: 12000 } } })
      service.previews.now = () => globalPreview.generatedAt + 15 * 60_000 + 1
      try {
        service.updateGlobalDefaults(
          {
            settings: { intervals: { memory: 12000 } },
            expectedVersion: defaults.version,
            previewFingerprint: globalPreview.fingerprint,
          },
          actor(),
        )
        throw new Error('expected preview_expired')
      } catch (error) {
        expect(error).toBeInstanceOf(AgentConfigurationError)
        expect((error as AgentConfigurationError).code).toBe('preview_expired')
      }
      service.previews.now = () => globalPreview.generatedAt
      const freshGlobal = service.previewGlobal({ settings: { intervals: { memory: 12000 } } })
      const updated = service.updateGlobalDefaults(
        {
          settings: { intervals: { memory: 12000 } },
          expectedVersion: defaults.version,
          previewFingerprint: freshGlobal.fingerprint,
        },
        actor(),
      )
      expect(updated.summary.changed).toBeGreaterThanOrEqual(1)

      const second = await supportingMachine(context)
      await makeMachineManaged(context, second)
      const bulkPreview = service.previewBulk({
        machineIds: [machineId, second],
        action: { type: 'set-overrides', overrides: { intervals: { cpu: 14000 } } },
      })
      service.previews.now = () => bulkPreview.generatedAt + 15 * 60_000 + 1
      try {
        service.applyBulk(
          {
            machineIds: [machineId, second],
            action: { type: 'set-overrides', overrides: { intervals: { cpu: 14000 } } },
            previewFingerprint: bulkPreview.fingerprint,
          },
          actor(),
        )
        throw new Error('expected preview_expired')
      } catch (error) {
        expect(error).toBeInstanceOf(AgentConfigurationError)
        expect((error as AgentConfigurationError).code).toBe('preview_expired')
      }

      const history = service.listRevisions(machineId)
      const target = history.items[history.items.length - 1]!
      service.previews.now = () => Date.now()
      const rollbackPreview = service.previewRollback(machineId, target.revision)
      const rollbackCurrent = service.getMachineConfiguration(machineId)
      service.previews.now = () => rollbackPreview.generatedAt + 15 * 60_000 + 1
      try {
        service.rollbackMachine(
          machineId,
          {
            revision: target.revision,
            expectedVersion: rollbackCurrent.version,
            previewFingerprint: rollbackPreview.fingerprint,
          },
          actor(),
        )
        throw new Error('expected preview_expired')
      } catch (error) {
        expect(error).toBeInstanceOf(AgentConfigurationError)
        expect((error as AgentConfigurationError).code).toBe('preview_expired')
      }
    } finally {
      context.close()
    }
  })
  test('machine preview supports rollback proposals with the same fingerprint as rollback apply', async () => {
    const context = createTestContext()
    try {
      const machineId = await supportingMachine(context)
      const service = context.services.agentConfiguration
      service.setPublisher(() => true)
      await makeMachineManaged(context, machineId, { intervals: { cpu: 11000 } })
      const preview = service.previewMachine(machineId, { rollbackToRevision: 1 })
      const current = service.getMachineConfiguration(machineId)
      const rolledBack = service.rollbackMachine(
        machineId,
        {
          revision: 1,
          expectedVersion: current.version,
          previewFingerprint: preview.fingerprint,
        },
        actor(),
      )
      expect(rolledBack.changed).toBe(true)
      expect(rolledBack.revision).toBe(current.desiredRevision + 1)
      expect(rolledBack.configuration.resolvedConfig.intervals.cpu).toBe(11000)
    } finally {
      context.close()
    }
  })
})

describe('availability heartbeat interaction', () => {
  test('long central heartbeat extends effective thresholds and prevents false offline', async () => {
    const context = createTestContext()
    try {
      const machineId = await supportingMachine(context)
      const service = context.services.agentConfiguration
      await makeMachineManaged(context, machineId, { intervals: { heartbeat: 60000 } })
      const machine = service.getMachineConfiguration(machineId)
      expect(machine.availability.heartbeatIntervalMs).toBe(60000)
      expect(machine.availability.effectiveUnreachableAfterSeconds).toBeGreaterThanOrEqual(122)
      expect(machine.availability.effectiveOfflineAfterSeconds).toBeGreaterThanOrEqual(185)
      const base = 1_000_000_000
      service.delivery.handleAck(
        machineId,
        {
          type: 'config_applied',
          seq: 1,
          bootId: 'boot',
          sessionId: 'session-test',
          schemaVersion: 1,
          revision: machine.desiredRevision,
          generation: machine.generation,
          digest: machine.desiredDigest!,
          appliedAt: base,
          status: 'applied',
          reasonCode: 'applied',
          limitations: [],
          effectiveConfig: machine.desiredConfig,
        },
        base,
      )
      context.services.db
        .update(machines)
        .set({ status: 'online', lastHeartbeatAt: base - 70_000, lastSeenAt: base - 70_000 })
        .where(eq(machines.id, machineId))
        .run()
      const availability = new AvailabilityService(
        context.services.db,
        context.services.machines,
        context.services.logger,
      )
      availability.tick(base)
      expect(context.services.machines.getRow(machineId)?.status).toBe('online')
      availability.tick(base - 70_000 + 130_000)
      expect(context.services.machines.getRow(machineId)?.status).toBe('unreachable')
      availability.tick(base - 70_000 + 190_000)
      expect(context.services.machines.getRow(machineId)?.status).toBe('offline')
      expect(effectiveAvailabilityWindows(20, 60, 60000).offlineSeconds).toBeGreaterThanOrEqual(185)
    } finally {
      context.close()
    }
  })
})
