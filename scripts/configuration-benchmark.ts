#!/usr/bin/env bun
/**
 * Centralized agent configuration benchmark.
 *
 * Always runs against an isolated temporary SQLite database and synthetic
 * machines. Never contacts real agents, networks or production databases.
 */
import { statSync } from 'node:fs'
import { createTestContext, enrollMachine, snapshot, type TestContext } from '../tests/helpers.ts'

if (process.env.NODE_ENV === 'production') {
  throw new Error('Configuration benchmark refuses to run with NODE_ENV=production')
}

const CAPABILITY = 'monitoring_config.v1'
const FLEETS = (process.env.BENCH_CONFIG_FLEETS ?? '10,50,100,250')
  .split(',')
  .map((value) => Number(value.trim()))
  .filter((value) => Number.isInteger(value) && value > 0)
const ITERATIONS = Math.max(1, Number(process.env.BENCH_CONFIG_ITERATIONS ?? 5))
const APPLY_ITERATIONS = Math.max(1, Math.min(ITERATIONS, 2))
const PROFILE_COUNT = Math.max(1, Number(process.env.BENCH_CONFIG_PROFILES ?? 5))
const OVERRIDE_RATIO = Math.min(
  1,
  Math.max(0, Number(process.env.BENCH_CONFIG_OVERRIDE_RATIO ?? 0.25)),
)
const ONLINE_RATIO = Math.min(1, Math.max(0, Number(process.env.BENCH_CONFIG_ONLINE_RATIO ?? 0.85)))
const OUTPUT = process.env.BENCH_CONFIG_OUTPUT ?? 'json'
const MODE = process.env.BENCH_CONFIG_MODE ?? 'all'
const COMBINED_SECONDS = Math.max(1, Number(process.env.BENCH_CONFIG_COMBINED_SECONDS ?? 15))
const RETENTION_WORKLOADS = (process.env.BENCH_CONFIG_RETENTION ?? '50x200,100x250,250x250')
  .split(',')
  .map((item) => item.trim().split('x').map(Number))
  .filter((parts) => parts.length === 2 && parts[0]! > 0 && parts[1]! > 0)
  .map(([machines, revisions]) => ({ machines: machines!, revisions: revisions! }))
if (FLEETS.length === 0) throw new Error('BENCH_CONFIG_FLEETS has no valid fleet sizes')

const actor = { id: 'benchmark', type: 'system' as const }
const ALL_COLLECTORS = [
  'cpu',
  'memory',
  'network',
  'diskio',
  'filesystem',
  'docker',
  'systemd',
  'temperature',
  'hardware',
  'updates',
  'gpu',
  'tailscale',
  'processes',
]

function round(value: number): number {
  return Math.round(value * 100) / 100
}

function percentile(sorted: number[], value: number): number {
  if (sorted.length === 0) return 0
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((value / 100) * sorted.length) - 1),
  )
  return sorted[index] as number
}

function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  return {
    samples: sorted.length,
    median: round(percentile(sorted, 50)),
    p95: round(percentile(sorted, 95)),
    p99: round(percentile(sorted, 99)),
    max: round(sorted.at(-1) ?? 0),
  }
}

async function measure(
  fn: () => unknown | Promise<unknown>,
  iterations = ITERATIONS,
): Promise<{ stats: ReturnType<typeof stats>; totalMs: number }> {
  await fn()
  const timings: number[] = []
  for (let index = 0; index < iterations; index += 1) {
    const started = performance.now()
    await fn()
    timings.push(performance.now() - started)
  }
  return { stats: stats(timings), totalMs: round(timings.reduce((sum, value) => sum + value, 0)) }
}

function writeCount(context: TestContext): number {
  return Number(
    (context.runtime.sqlite.query('SELECT total_changes() AS value').get() as { value: number })
      .value ?? 0,
  )
}

function count(context: TestContext, table: string): number {
  return Number(
    (
      context.runtime.sqlite.query(`SELECT COUNT(*) AS value FROM ${table}`).get() as {
        value: number
      }
    ).value ?? 0,
  )
}

function databaseSize(path: string): { bytes: number; walBytes: number } {
  const size = (file: string) => {
    try {
      return statSync(file).size
    } catch {
      return 0
    }
  }
  return { bytes: size(path), walBytes: size(`${path}-wal`) }
}

function machineInfo(context: TestContext) {
  return new Map(
    (
      context.runtime.sqlite.query('SELECT id, status FROM machines').all() as Array<{
        id: string
        status: string
      }>
    ).map((row) => [row.id, row]),
  )
}

function setupFleet(size: number) {
  const context = createTestContext()
  const now = Date.now()
  const ids: string[] = []
  for (let index = 0; index < size; index += 1) {
    const enrolled = enrollMachine(context)
    ids.push(enrolled.machineId)
    const online = index / size <= ONLINE_RATIO
    const supported = index % 17 !== 0
    const capabilities = supported ? ['commands', 'latency', CAPABILITY] : ['commands', 'latency']
    context.runtime.sqlite
      .query(
        `UPDATE machines SET display_name = ?, hostname = ?, status = ?, last_heartbeat_at = ?, last_seen_at = ?, capabilities = ? WHERE id = ?`,
      )
      .run(
        `bench-machine-${String(index + 1).padStart(3, '0')}`,
        `bench-host-${index + 1}`,
        online ? 'online' : 'offline',
        now,
        now,
        JSON.stringify(capabilities),
        enrolled.machineId,
      )
  }
  const service = context.services.agentConfiguration
  service.setPublisher(null)
  const profiles = Array.from({ length: Math.min(PROFILE_COUNT, Math.max(1, size)) }, (_, index) =>
    service.createProfile(
      {
        name: `Benchmark profile ${index + 1}`,
        description: 'Synthetic configuration benchmark profile',
        settings: {
          enabledCollectors: ['cpu', 'memory', 'network'],
          intervals: { cpu: 10000 + index * 1000 },
        },
      },
      actor,
    ),
  )
  const managed: string[] = []
  const local: string[] = []
  const unsupported: string[] = []
  const offline: string[] = []
  for (let index = 0; index < ids.length; index += 1) {
    const id = ids[index]!
    const info = machineInfo(context).get(id)
    const supported = index % 17 !== 0
    const shouldManage = supported && index % 5 !== 0
    if (!supported) {
      unsupported.push(id)
    } else if (!shouldManage) {
      local.push(id)
    }
    if (info?.status !== 'online') offline.push(id)
    if (!shouldManage) continue
    const profile = profiles[Math.floor(index / 5) % profiles.length]!
    const proposal = {
      mode: 'managed' as const,
      profileId: profile.id,
      ...(index / size < OVERRIDE_RATIO
        ? { overrides: { intervals: { diskio: 15000 + (index % 5) * 1000 } } }
        : {}),
    }
    const current = service.getMachineConfiguration(id)
    const preview = service.previewMachine(id, {
      ...proposal,
      expectedVersion: current.version,
    })
    service.updateMachineConfiguration(
      id,
      {
        ...proposal,
        expectedVersion: current.version,
        previewFingerprint: preview.fingerprint,
        reason: 'benchmark setup',
      },
      actor,
    )
    managed.push(id)
  }
  return { context, ids, profiles, managed, local, unsupported, offline }
}

function acknowledgeApplied(context: TestContext, machineId: string, seq = 1): void {
  const service = context.services.agentConfiguration
  const config = service.getMachineConfiguration(machineId)
  if (!config.desiredDigest) return
  service.delivery.handleAck(
    machineId,
    {
      type: 'config_applied',
      seq,
      bootId: 'benchmark-boot',
      sessionId: 'benchmark-session',
      schemaVersion: 1,
      revision: config.desiredRevision,
      generation: config.generation,
      digest: config.desiredDigest,
      appliedAt: Date.now(),
      status: 'applied',
      reasonCode: 'applied',
      limitations: [],
      effectiveConfig: config.desiredConfig ?? null,
      supportedCollectors: ALL_COLLECTORS,
      activeCollectors: ALL_COLLECTORS,
    },
    Date.now(),
  )
}

async function benchmarkFleet(size: number) {
  const started = performance.now()
  const { context, ids, profiles, managed, local, unsupported, offline } = setupFleet(size)
  try {
    const service = context.services.agentConfiguration
    const primaryMachine = managed.find((id) => !offline.includes(id)) ?? managed[0] ?? ids[0]!
    const onlineManaged = managed.filter((id) => !offline.includes(id))
    const bulkTargets = onlineManaged.slice(0, Math.max(1, Math.min(30, Math.ceil(size * 0.15))))
    const operations: Record<string, unknown> = {}

    operations.catalog = await measure(() => service.getCatalog())
    operations.overview = await measure(() => service.getOverview())
    operations.machineConfiguration = await measure(() =>
      service.getMachineConfiguration(primaryMachine),
    )
    operations.history = await measure(() => service.listRevisions(primaryMachine, { limit: 25 }))

    // Effective resolution pure helper on representative config layers.
    const globalSettings = { intervals: { memory: 12000 } }
    const profileSettings = { intervals: { cpu: 11000 }, enabledCollectors: ['cpu', 'memory'] }
    const machineOverrides = { intervals: { diskio: 14000 }, monitoredServices: ['ssh.service'] }
    const { resolveMonitoringConfig } = await import(
      '../apps/server/src/services/agent-configuration/resolver.ts'
    )
    operations.effectiveResolution = await measure(
      () =>
        resolveMonitoringConfig({
          global: globalSettings,
          profile: profileSettings,
          machine: machineOverrides,
        }),
      50,
    )

    const globalApplyTimings: number[] = []
    let globalRevisions = 0
    let globalWrites = 0
    for (let index = 0; index < APPLY_ITERATIONS; index += 1) {
      const target = 12000 + (index % 2) * 1000
      const preview = service.previewGlobal({ settings: { intervals: { memory: target } } })
      const defaults = service.getDefaults()
      const revisionsBefore = count(context, 'agent_configuration_revisions')
      const writesBefore = writeCount(context)
      const startedAt = performance.now()
      service.updateGlobalDefaults(
        {
          settings: { intervals: { memory: target } },
          expectedVersion: defaults.version,
          previewFingerprint: preview.fingerprint,
          reason: 'benchmark global defaults',
        },
        actor,
      )
      globalApplyTimings.push(performance.now() - startedAt)
      globalRevisions += count(context, 'agent_configuration_revisions') - revisionsBefore
      globalWrites += writeCount(context) - writesBefore
    }
    operations.globalPreview = await measure(() =>
      service.previewGlobal({ settings: { intervals: { memory: 13000 } } }),
    )
    operations.globalApply = {
      stats: stats(globalApplyTimings),
      revisionsCreated: globalRevisions,
      writes: globalWrites,
    }

    const profile = profiles[0]!
    operations.profilePreview = await measure(() =>
      service.previewProfile(profile.id, { settings: { intervals: { cpu: 12000 } } }),
    )
    const profileApplyTimings: number[] = []
    let profileRevisions = 0
    for (let index = 0; index < APPLY_ITERATIONS; index += 1) {
      const target = 12000 + (index % 2) * 1000
      const preview = service.previewProfile(profile.id, {
        settings: { intervals: { cpu: target } },
      })
      const current = service.getProfile(profile.id)
      const revisionsBefore = count(context, 'agent_configuration_revisions')
      const startedAt = performance.now()
      service.updateProfile(
        profile.id,
        {
          settings: { intervals: { cpu: target } },
          expectedVersion: current.version,
          previewFingerprint: preview.fingerprint,
          reason: 'benchmark profile update',
        },
        actor,
      )
      profileApplyTimings.push(performance.now() - startedAt)
      profileRevisions += count(context, 'agent_configuration_revisions') - revisionsBefore
    }
    operations.profileApply = {
      stats: stats(profileApplyTimings),
      revisionsCreated: profileRevisions,
    }

    operations.machinePreview = await measure(() =>
      service.previewMachine(primaryMachine, {
        overrides: { intervals: { cpu: 15000 } },
        expectedVersion: service.getMachineConfiguration(primaryMachine).version,
      }),
    )
    const machineApplyTimings: number[] = []
    let machineRevisions = 0
    for (let index = 0; index < APPLY_ITERATIONS; index += 1) {
      const target = 15000 + (index % 2) * 1000
      const current = service.getMachineConfiguration(primaryMachine)
      const preview = service.previewMachine(primaryMachine, {
        overrides: { intervals: { cpu: target } },
        expectedVersion: current.version,
      })
      const revisionsBefore = count(context, 'agent_configuration_revisions')
      const startedAt = performance.now()
      service.updateMachineConfiguration(
        primaryMachine,
        {
          overrides: { intervals: { cpu: target } },
          expectedVersion: current.version,
          previewFingerprint: preview.fingerprint,
          reason: 'benchmark machine override',
        },
        actor,
      )
      machineApplyTimings.push(performance.now() - startedAt)
      machineRevisions += count(context, 'agent_configuration_revisions') - revisionsBefore
    }
    operations.machineApply = {
      stats: stats(machineApplyTimings),
      revisionsCreated: machineRevisions,
    }

    const bulkProfilePreview = service.previewBulk({
      machineIds: bulkTargets,
      action: { type: 'assign-profile', profileId: profiles[profiles.length > 1 ? 1 : 0]!.id },
    })
    const bulkPreviewTimings: number[] = []
    const bulkApplyTimings: number[] = []
    for (let index = 0; index < APPLY_ITERATIONS; index += 1) {
      const targetProfile = profiles[(index + 1) % profiles.length]!
      const previewStarted = performance.now()
      const preview = service.previewBulk({
        machineIds: bulkTargets,
        action: { type: 'assign-profile', profileId: targetProfile.id },
      })
      bulkPreviewTimings.push(performance.now() - previewStarted)
      const applyStarted = performance.now()
      service.applyBulk(
        {
          machineIds: bulkTargets,
          action: { type: 'assign-profile', profileId: targetProfile.id },
          previewFingerprint: preview.fingerprint,
          reason: 'benchmark bulk profile',
        },
        actor,
      )
      bulkApplyTimings.push(performance.now() - applyStarted)
    }
    void bulkProfilePreview
    operations.bulkProfileAssign = {
      preview: stats(bulkPreviewTimings),
      apply: stats(bulkApplyTimings),
      targets: bulkTargets.length,
    }

    const bulkOverrideTimings: number[] = []
    for (let index = 0; index < APPLY_ITERATIONS; index += 1) {
      const overrides = { intervals: { network: 7000 + (index % 2) * 1000 } }
      const preview = service.previewBulk({
        machineIds: bulkTargets,
        action: { type: 'set-overrides', overrides },
      })
      const startedAt = performance.now()
      service.applyBulk(
        {
          machineIds: bulkTargets,
          action: { type: 'set-overrides', overrides },
          previewFingerprint: preview.fingerprint,
          reason: 'benchmark bulk overrides',
        },
        actor,
      )
      bulkOverrideTimings.push(performance.now() - startedAt)
    }
    operations.bulkOverride = { stats: stats(bulkOverrideTimings), targets: bulkTargets.length }

    const bulkResetTimings: number[] = []
    for (let index = 0; index < 1; index += 1) {
      const preview = service.previewBulk({
        machineIds: bulkTargets,
        action: { type: 'reset-overrides' },
      })
      const startedAt = performance.now()
      service.applyBulk(
        {
          machineIds: bulkTargets,
          action: { type: 'reset-overrides' },
          previewFingerprint: preview.fingerprint,
          reason: 'benchmark bulk reset',
        },
        actor,
      )
      bulkResetTimings.push(performance.now() - startedAt)
    }
    operations.bulkReset = { stats: stats(bulkResetTimings), targets: bulkTargets.length }

    operations.rollbackPreview = await measure(() => service.previewRollback(primaryMachine, 1))
    const rollbackConfig = service.getMachineConfiguration(primaryMachine)
    const rollbackPreview = service.previewRollback(primaryMachine, 1)
    const rollbackStarted = performance.now()
    service.rollbackMachine(
      primaryMachine,
      {
        revision: 1,
        expectedVersion: rollbackConfig.version,
        previewFingerprint: rollbackPreview.fingerprint,
        reason: 'benchmark rollback',
      },
      actor,
    )
    operations.rollbackApply = {
      stats: stats([performance.now() - rollbackStarted]),
      totalRevision: service.getMachineConfiguration(primaryMachine).desiredRevision,
    }

    // Reconnect/ack reconciliation and no-op write suppression.
    acknowledgeApplied(context, primaryMachine)
    const synchronizedConfig = service.getMachineConfiguration(primaryMachine)
    const beforeReconnectWrites = writeCount(context)
    let deliveryEvents = 0
    const unsubscribe = context.services.bus.on('agent.configuration.changed', () => {
      deliveryEvents += 1
    })
    const reconnectStart = performance.now()
    const hello = service.delivery.prepareHello(primaryMachine, [CAPABILITY], Date.now())
    service.delivery.confirmHello(primaryMachine, hello ?? undefined, true, Date.now())
    const duplicateAckStart = performance.now()
    service.delivery.handleAck(
      primaryMachine,
      {
        type: 'config_applied',
        seq: 2,
        bootId: 'benchmark-boot',
        sessionId: 'benchmark-session',
        schemaVersion: 1,
        revision: synchronizedConfig.desiredRevision,
        generation: synchronizedConfig.generation,
        digest: synchronizedConfig.desiredDigest!,
        appliedAt: Date.now(),
        status: 'applied',
        reasonCode: 'applied',
        limitations: [],
        effectiveConfig: synchronizedConfig.desiredConfig ?? null,
        supportedCollectors: ALL_COLLECTORS,
        activeCollectors: ALL_COLLECTORS,
      },
      Date.now(),
    )
    const duplicateAckMs = performance.now() - duplicateAckStart
    const reconnectMs = performance.now() - reconnectStart
    const reconnectWrites = writeCount(context) - beforeReconnectWrites
    unsubscribe()
    operations.reconnectAndDuplicateAck = {
      stats: stats([reconnectMs]),
      duplicateAckMs: round(duplicateAckMs),
      writes: reconnectWrites,
      events: deliveryEvents,
      deliveredRevision: hello?.revision ?? null,
    }

    const noops: Record<string, unknown> = {}
    const profileBefore = service.getProfile(profile.id)
    const revisionsBeforeNoop = count(context, 'agent_configuration_revisions')
    const writesBeforeProfileMeta = writeCount(context)
    service.updateProfile(
      profile.id,
      {
        name: `${profile.name} renamed`,
        description: 'Metadata only benchmark change',
        expectedVersion: profileBefore.version,
      },
      actor,
    )
    noops.profileMetadata = {
      rowChanges: writeCount(context) - writesBeforeProfileMeta,
      revisionsCreated: count(context, 'agent_configuration_revisions') - revisionsBeforeNoop,
      versionBefore: profileBefore.version,
      versionAfter: service.getProfile(profile.id).version,
    }

    const stableMachine = service.getMachineConfiguration(primaryMachine)
    const writesBeforeEquivalentOverride = writeCount(context)
    const revisionsBeforeEquivalentOverride = count(context, 'agent_configuration_revisions')
    const sameProposal = stableMachine.overrides
    const equivalentPreview = service.previewMachine(primaryMachine, {
      overrides: sameProposal,
      expectedVersion: stableMachine.version,
    })
    const equivalent = service.updateMachineConfiguration(
      primaryMachine,
      {
        overrides: sameProposal,
        expectedVersion: stableMachine.version,
        previewFingerprint: equivalentPreview.fingerprint,
        reason: 'equivalent no-op',
      },
      actor,
    )
    noops.equivalentMachineOverride = {
      changed: equivalent.changed,
      rowChanges: writeCount(context) - writesBeforeEquivalentOverride,
      revisionsCreated:
        count(context, 'agent_configuration_revisions') - revisionsBeforeEquivalentOverride,
    }

    const writesBeforeCapabilities = writeCount(context)
    const current = service.getMachineConfiguration(primaryMachine)
    const duplicateSavedWrites = writeCount(context)
    service.delivery.handleAck(
      primaryMachine,
      {
        type: 'config_applied',
        seq: 3,
        bootId: 'benchmark-boot',
        sessionId: 'benchmark-session',
        schemaVersion: 1,
        revision: current.desiredRevision,
        generation: current.generation,
        digest: current.desiredDigest!,
        appliedAt: Date.now(),
        status: 'applied',
        reasonCode: 'applied',
        limitations: [],
        effectiveConfig: current.desiredConfig ?? null,
        supportedCollectors: ALL_COLLECTORS,
        activeCollectors: ALL_COLLECTORS,
      },
      Date.now(),
    )
    noops.repeatedEquivalentAck = {
      rowChanges: writeCount(context) - duplicateSavedWrites,
      totalWritesIncludingSetup: writeCount(context) - writesBeforeCapabilities,
    }

    const repeats = 5
    const repeatedWrites = writeCount(context)
    const repeatedEventsBefore = deliveryEvents
    let repeatedEvents = 0
    const unsubscribeReconnect = context.services.bus.on('agent.configuration.changed', () => {
      repeatedEvents += 1
    })
    for (let index = 0; index < repeats; index += 1) {
      const snapshotHello = service.delivery.prepareHello(primaryMachine, [CAPABILITY], Date.now())
      service.delivery.confirmHello(primaryMachine, snapshotHello ?? undefined, true, Date.now())
    }
    unsubscribeReconnect()
    noops.repeatedSynchronizedReconnects = {
      count: repeats,
      rowChanges: writeCount(context) - repeatedWrites,
      events: repeatedEvents,
      previousEvents: repeatedEventsBefore,
    }

    const db = databaseSize(context.services.config.databasePath)
    const result = {
      fleetSize: size,
      distribution: {
        total: ids.length,
        profiles: profiles.length,
        managed: managed.length,
        local: local.length,
        unsupported: unsupported.length,
        offline: offline.length,
        overrideRatio: OVERRIDE_RATIO,
        onlineRatio: ONLINE_RATIO,
      },
      iterations: ITERATIONS,
      operations,
      noops,
      database: {
        bytes: db.bytes,
        walBytes: db.walBytes,
        totalBytes: db.bytes + db.walBytes,
        revisions: count(context, 'agent_configuration_revisions'),
      },
      rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
      elapsedMs: round(performance.now() - started),
    }
    return result
  } finally {
    context.close()
  }
}

async function benchmarkRetention(machineCount: number, revisionDepth: number) {
  const context = createTestContext()
  try {
    const service = context.services.agentConfiguration
    const ids: string[] = []
    for (let index = 0; index < machineCount; index += 1) {
      const id = enrollMachine(context).machineId
      service.ensureState(id)
      ids.push(id)
    }
    const sqlite = context.runtime.sqlite
    const insert = sqlite.prepare(
      `INSERT INTO agent_configuration_revisions
        (machine_id, revision, generation, mode, digest, schema_version, effective_config, previous_revision, previous_digest, source, action, actor_type, actor_id, profile_id, reason, created_at)
       VALUES (?, ?, ?, 'local', ?, 1, NULL, ?, NULL, 'benchmark', 'seed', 'system', 'benchmark', NULL, 'retention benchmark', ?)`,
    )
    const digest = 'a'.repeat(64)
    const now = Date.now()
    sqlite.exec('BEGIN')
    try {
      for (const machineId of ids) {
        const state = sqlite
          .query('SELECT generation FROM agent_configuration_machines WHERE machine_id = ?')
          .get(machineId) as { generation: string }
        for (let revision = 1; revision <= revisionDepth; revision += 1) {
          insert.run(
            machineId,
            revision,
            state.generation,
            digest,
            revision > 1 ? revision - 1 : null,
            now - (revisionDepth - revision) * 1000,
          )
        }
        sqlite
          .query(
            `UPDATE agent_configuration_machines SET desired_revision = ?, applied_revision = 5, last_failure_revision = 10 WHERE machine_id = ?`,
          )
          .run(revisionDepth, machineId)
      }
    } finally {
      sqlite.exec('COMMIT')
    }
    const before = count(context, 'agent_configuration_revisions')
    const rssBefore = process.memoryUsage().rss
    const started = performance.now()
    const deleted = service.pruneRevisions(200)
    const durationMs = performance.now() - started
    const after = count(context, 'agent_configuration_revisions')
    const sample = sqlite
      .query(
        `SELECT revision FROM agent_configuration_revisions WHERE machine_id = ? AND revision IN (5, 10, ?) ORDER BY revision`,
      )
      .all(ids[0]!, revisionDepth) as Array<{ revision: number }>
    return {
      machines: machineCount,
      revisionsPerMachine: revisionDepth,
      revisionsBefore: before,
      revisionsAfter: after,
      deleted,
      expectedProtectedRevisions: 3,
      sampleProtectedPresent: sample.map((row) => row.revision),
      durationMs: round(durationMs),
      msPerDeletedRevision: deleted > 0 ? round(durationMs / deleted) : 0,
      rssBeforeMb: Math.round(rssBefore / 1024 / 1024),
      rssAfterMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
      dbBytes: databaseSize(context.services.config.databasePath).bytes,
    }
  } finally {
    context.close()
  }
}

async function benchmarkCombined() {
  const context = createTestContext()
  try {
    const size = 10
    const service = context.services.agentConfiguration
    const ids: string[] = []
    const sequences = new Map<string, number>()
    const startedAt = Date.now()
    for (let index = 0; index < size; index += 1) {
      const enrolled = enrollMachine(context)
      ids.push(enrolled.machineId)
      sequences.set(enrolled.machineId, 0)
      context.runtime.sqlite
        .query(
          `UPDATE machines SET display_name = ?, hostname = ?, status = 'online', last_heartbeat_at = ?, last_seen_at = ?, capabilities = ? WHERE id = ?`,
        )
        .run(
          `combined-${index + 1}`,
          `combined-host-${index + 1}`,
          startedAt,
          startedAt,
          JSON.stringify(['commands', 'latency', CAPABILITY]),
          enrolled.machineId,
        )
    }
    const profile = service.createProfile(
      { name: 'Combined benchmark profile', settings: { intervals: { cpu: 10000 } } },
      actor,
    )
    const deliveryLatencies: number[] = []
    let delivered = 0
    let acked = 0
    const delivery = service.delivery
    service.setPublisher((machineId, envelope) => {
      const sentAt = performance.now()
      delivered += 1
      queueMicrotask(() => {
        if (envelope.mode === 'managed' && envelope.config) {
          delivery.handleAck(
            machineId,
            {
              type: 'config_applied',
              seq: 1,
              bootId: 'combined-boot',
              sessionId: 'combined-session',
              schemaVersion: envelope.schemaVersion,
              revision: envelope.revision,
              generation: envelope.generation,
              digest: envelope.digest,
              appliedAt: Date.now(),
              status: 'applied',
              reasonCode: 'applied',
              limitations: [],
              effectiveConfig: envelope.config,
              supportedCollectors: ALL_COLLECTORS,
              activeCollectors: ALL_COLLECTORS,
            },
            Date.now(),
          )
        } else {
          delivery.handleAck(
            machineId,
            {
              type: 'config_applied',
              seq: 1,
              bootId: 'combined-boot',
              sessionId: 'combined-session',
              schemaVersion: envelope.schemaVersion,
              revision: envelope.revision,
              generation: envelope.generation,
              digest: envelope.digest,
              appliedAt: Date.now(),
              status: 'applied',
              reasonCode: 'applied',
              limitations: [],
            },
            Date.now(),
          )
        }
        acked += 1
        deliveryLatencies.push(performance.now() - sentAt)
      })
      return true
    })
    for (let index = 0; index < ids.length; index += 1) {
      const id = ids[index]!
      const current = service.getMachineConfiguration(id)
      const preview = service.previewMachine(id, {
        mode: 'managed',
        profileId: profile.id,
        expectedVersion: current.version,
      })
      service.updateMachineConfiguration(
        id,
        {
          mode: 'managed',
          profileId: profile.id,
          expectedVersion: current.version,
          previewFingerprint: preview.fingerprint,
          reason: 'combined setup',
        },
        actor,
      )
    }

    const telemetryBase = snapshot()
    let telemetryGenerated = 0
    let telemetryAccepted = 0
    let configUpdates = 0
    let reconnects = 0
    let duplicateAcks = 0
    const tickLatencies: number[] = []
    let maxTimerDelay = 0
    let expectedNext = performance.now() + 100
    const interval = 100
    const endAt = performance.now() + COMBINED_SECONDS * 1000
    const telemetryBefore = count(context, 'telemetry_snapshots')
    const configLatencyBefore = deliveryLatencies.length
    while (performance.now() < endAt) {
      const tickStarted = performance.now()
      const delay = tickStarted - expectedNext
      if (delay > maxTimerDelay) maxTimerDelay = delay
      expectedNext = tickStarted + interval
      for (const id of ids) {
        const seq = (sequences.get(id) ?? 0) + 1
        sequences.set(id, seq)
        telemetryGenerated += 1
        const result = context.services.telemetry.ingest(
          {
            machineId: id,
            bootId: 'combined-boot',
            sessionId: 'combined-session',
            receivedAt: Date.now(),
            currentSessionId: null,
          },
          seq,
          startedAt + seq * interval,
          {
            ...telemetryBase,
            cpu: {
              ...telemetryBase.cpu,
              usagePct: 10 + (seq % 50),
            },
          },
        )
        if (result.accepted) telemetryAccepted += 1
      }
      if (configUpdates % 5 === 0) {
        const currentProfile = service.getProfile(profile.id)
        const target = 11000 + (configUpdates % 2) * 1000
        const preview = service.previewProfile(profile.id, {
          settings: { intervals: { cpu: target } },
        })
        service.updateProfile(
          profile.id,
          {
            settings: { intervals: { cpu: target } },
            expectedVersion: currentProfile.version,
            previewFingerprint: preview.fingerprint,
            reason: 'combined profile update',
          },
          actor,
        )
      }
      if (configUpdates % 7 === 0) {
        const id = ids[configUpdates % ids.length]!
        const current = service.getMachineConfiguration(id)
        const preview = service.previewMachine(id, {
          overrides: { intervals: { diskio: 16000 + (configUpdates % 3) * 1000 } },
          expectedVersion: current.version,
        })
        service.updateMachineConfiguration(
          id,
          {
            overrides: { intervals: { diskio: 16000 + (configUpdates % 3) * 1000 } },
            expectedVersion: current.version,
            previewFingerprint: preview.fingerprint,
            reason: 'combined machine override',
          },
          actor,
        )
      }
      if (configUpdates % 3 === 0) {
        const id = ids[configUpdates % ids.length]!
        const hello = service.delivery.prepareHello(id, [CAPABILITY], Date.now())
        service.delivery.confirmHello(id, hello ?? undefined, true, Date.now())
        reconnects += 1
      }
      if (configUpdates % 4 === 0) {
        const id = ids[configUpdates % ids.length]!
        const current = service.getMachineConfiguration(id)
        if (current.desiredDigest) {
          service.delivery.handleAck(
            id,
            {
              type: 'config_applied',
              seq: 2,
              bootId: 'combined-boot',
              sessionId: 'combined-session',
              schemaVersion: 1,
              revision: current.desiredRevision,
              generation: current.generation,
              digest: current.desiredDigest,
              appliedAt: Date.now(),
              status: 'applied',
              reasonCode: 'applied',
              limitations: [],
              effectiveConfig: current.desiredConfig ?? null,
              supportedCollectors: ALL_COLLECTORS,
              activeCollectors: ALL_COLLECTORS,
            },
            Date.now(),
          )
          duplicateAcks += 1
        }
      }
      configUpdates += 1
      tickLatencies.push(performance.now() - tickStarted)
      const remaining = expectedNext - performance.now()
      if (remaining > 0) await Bun.sleep(Math.min(remaining, interval))
    }
    await Bun.sleep(0)
    const telemetryAfter = count(context, 'telemetry_snapshots')
    const configStateCounts = context.runtime.sqlite
      .query(
        `SELECT delivery_status AS status, COUNT(*) AS count FROM agent_configuration_machines GROUP BY delivery_status`,
      )
      .all() as Array<{ status: string; count: number }>
    return {
      seconds: COMBINED_SECONDS,
      machines: size,
      telemetry: {
        generated: telemetryGenerated,
        accepted: telemetryAccepted,
        persisted: telemetryAfter - telemetryBefore,
        duplicatesOrMissing: telemetryGenerated - telemetryAccepted,
        tickLatencyMs: stats(tickLatencies),
      },
      configuration: {
        updates: configUpdates,
        delivered,
        acked,
        deliveryLatencyMs: stats(deliveryLatencies.slice(configLatencyBefore)),
        reconnects,
        duplicateAcks,
        generatedRevisionsTotal: count(context, 'agent_configuration_revisions'),
        deliveryStatusCounts: Object.fromEntries(
          configStateCounts.map((row) => [row.status, row.count]),
        ),
      },
      eventLoopMaxTimerDelayMs: round(maxTimerDelay),
      rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
      databaseBytes: databaseSize(context.services.config.databasePath).bytes,
    }
  } finally {
    context.close()
  }
}

const results: Record<string, unknown> = {
  generatedAt: new Date().toISOString(),
  environment: {
    bun: Bun.version,
    platform: process.platform,
    arch: process.arch,
    cpus: navigator.hardwareConcurrency,
    nodeEnv: process.env.NODE_ENV ?? 'unset',
  },
  parameters: {
    fleets: FLEETS,
    iterations: ITERATIONS,
    applyIterations: APPLY_ITERATIONS,
    profiles: PROFILE_COUNT,
    overrideRatio: OVERRIDE_RATIO,
    onlineRatio: ONLINE_RATIO,
    mode: MODE,
    combinedSeconds: COMBINED_SECONDS,
  },
}

if (MODE === 'all' || MODE === 'fleet') {
  const fleets = []
  for (const fleet of FLEETS) fleets.push(await benchmarkFleet(fleet))
  results.fleets = fleets
}
if (MODE === 'all' || MODE === 'retention') {
  const retention = []
  for (const workload of RETENTION_WORKLOADS) {
    retention.push(await benchmarkRetention(workload.machines, workload.revisions))
  }
  results.retention = retention
}
if (MODE === 'all' || MODE === 'combined') {
  results.combined = await benchmarkCombined()
}

if (OUTPUT === 'text') {
  console.log(`Configuration benchmark (${process.platform}/${process.arch}, Bun ${Bun.version})`)
  if (results.fleets) {
    const fleets = results.fleets as Array<{
      fleetSize: number
      distribution: { managed: number }
      operations: Record<string, unknown>
    }>
    for (const fleet of fleets) {
      console.log(`\nFleet ${fleet.fleetSize} (${fleet.distribution.managed} managed)`)
      for (const [name, value] of Object.entries(fleet.operations)) {
        const record = value as Record<string, unknown>
        const stat = (record.stats ?? record) as Record<string, number | undefined>
        const timing = (record.preview ?? stat) as Record<string, number | undefined>
        console.log(
          `  ${name}: median ${timing.median ?? timing.p50 ?? '—'}ms p95 ${timing.p95 ?? '—'}ms`,
        )
      }
    }
  }
  if (results.retention) console.log('\nRetention:', JSON.stringify(results.retention))
  if (results.combined) console.log('\nCombined:', JSON.stringify(results.combined))
} else {
  console.log(JSON.stringify(results, null, 2))
}
