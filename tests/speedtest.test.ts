import { describe, expect, test } from 'bun:test'
import type {
  SpeedtestProgressMessage,
  SpeedtestServerInput,
  SpeedtestSettingsDTO,
} from '@monitoring/protocol'
import { eq } from 'drizzle-orm'
import { createApp } from '../apps/server/src/app.ts'
import type { Auth } from '../apps/server/src/auth/config.ts'
import { createSpeedtestTransferHandler } from '../apps/server/src/speedtest-transfer.ts'
import { agentCommands, auditEvents, machines, speedTests } from '../packages/database/src/index.ts'
import {
  BUILTIN_SPEEDTEST_SERVERS,
  DEFAULT_SPEEDTEST_SETTINGS,
  parsePortExpression,
} from '../packages/protocol/src/index.ts'
import { createTestContext, enrollMachine, type TestContext } from './helpers.ts'

const NEW_AGENT = ['commands', 'speedtest', 'speedtest-fallback']

function online(context: TestContext, machineId: string, capabilities: string[] = NEW_AGENT) {
  context.services.db
    .update(machines)
    .set({
      status: 'online',
      lastHeartbeatAt: Date.now(),
      lastSeenAt: Date.now(),
      capabilities,
    })
    .where(eq(machines.id, machineId))
    .run()
}

function begin(context: TestContext, machineId: string, overrides: Record<string, unknown> = {}) {
  return context.services.speedtests.begin({
    machineId,
    actor: 'admin',
    confirmHighBandwidth: true,
    ...overrides,
  } as never)
}

function progress(
  testId: string,
  overrides: Partial<SpeedtestProgressMessage> = {},
): SpeedtestProgressMessage {
  return {
    type: 'speedtest_progress',
    bootId: 'boot-test',
    sessionId: 'session-test',
    testId,
    observedAt: Date.now(),
    phase: 'download',
    progress: 0.4,
    currentMbps: 120,
    latencyMs: 18,
    jitterMs: 2,
    downloadMbps: 120,
    uploadMbps: null,
    bytes: 1_000_000,
    elapsedMs: 1_000,
    error: null,
    ...overrides,
  }
}

function finish(
  context: TestContext,
  machineId: string,
  testId: string,
  overrides: Partial<SpeedtestProgressMessage> = {},
): void {
  context.services.speedtests.ingest(
    machineId,
    progress(testId, {
      phase: 'complete',
      progress: 1,
      currentMbps: null,
      downloadMbps: 100,
      uploadMbps: 20,
      latencyMs: 18,
      jitterMs: 2,
      error: null,
      ...overrides,
    }),
  )
}

function customServer(overrides: Partial<SpeedtestServerInput> = {}): SpeedtestServerInput {
  const base: SpeedtestServerInput = {
    id: 'test-server',
    name: 'Test server',
    provider: 'external-iperf3',
    host: 'speed.example.net',
    portExpression: '5200-5202',
    transports: ['tcp'],
    country: 'FR',
    city: null,
    region: 'Test region',
    capacityMbps: 10_000,
    ipVersions: ['4'],
    directions: ['download', 'upload'],
    maxDurationSeconds: null,
    maxStreams: null,
    maxBitrateMbps: null,
    priority: 500,
    enabled: true,
    classification: 'public',
    documentationUrl: null,
    notes: null,
  }
  return { ...base, ...overrides }
}

function fakeAuth(role: 'admin' | 'viewer' | null): Auth {
  return {
    api: {
      getSession: async () =>
        role
          ? {
              user: {
                id: `user-${role}`,
                name: role,
                email: `${role}@example.com`,
                role,
              },
              session: {
                id: `session-${role}`,
                userId: `user-${role}`,
                createdAt: new Date(),
                updatedAt: new Date(),
                expiresAt: new Date(Date.now() + 3_600_000),
                token: 'token',
              },
            }
          : null,
    },
    handler: async () => new Response(null, { status: 404 }),
  } as unknown as Auth
}

function appFor(context: TestContext, role: 'admin' | 'viewer' | null) {
  return createApp({
    config: { ...context.services.config, dashboardPublic: true },
    services: context.services,
    auth: fakeAuth(role),
    logger: context.services.logger,
  })
}

function globalSettings(context: TestContext, patch: Partial<SpeedtestSettingsDTO>) {
  return context.services.speedtestSettings.saveGlobal(patch, 'admin')
}

describe('speedtest port expressions', () => {
  test('parses singles, comma lists, ranges and overlaps', () => {
    const parsed = parsePortExpression('5200-5202, 5201, 5215')
    expect(parsed.valid).toBe(true)
    expect(parsed.ports).toEqual([5200, 5201, 5202, 5215])
    expect(parsed.count).toBe(4)
    expect(parsed.normalized).toBe('5200-5202,5215')
    expect(parsePortExpression('5200-5209,5215').count).toBe(11)
    expect(parsePortExpression(' 9201 - 9203 ').ports).toEqual([9201, 9202, 9203])
  })

  test('rejects invalid syntax, reversed ranges, out-of-range and excessive expansion', () => {
    for (const expression of ['', 'abc', '5202-5200', '0', '65536', '1-2-3', '5200,,5201']) {
      expect(parsePortExpression(expression).valid).toBe(false)
    }
    const excessive = parsePortExpression('1-200', 128)
    expect(excessive.valid).toBe(false)
    expect(excessive.error).toContain('128')
  })
})

describe('speedtest registry', () => {
  test('seeds the factory registry once and never recreates deleted entries', () => {
    const context = createTestContext()
    try {
      expect(context.services.speedtestSettings.listServers()).toHaveLength(
        BUILTIN_SPEEDTEST_SERVERS.length,
      )
      context.services.speedtestSettings.seed()
      expect(context.services.speedtestSettings.listServers()).toHaveLength(
        BUILTIN_SPEEDTEST_SERVERS.length,
      )
      const moji = context.services.speedtestSettings.server('moji-idf')
      expect(moji.host).toBe('iperf3.moji.fr')
      expect(moji.ports).toHaveLength(41)
      expect(moji.enabled).toBe(true)
      expect(moji.builtin).toBe(true)
      context.services.speedtestSettings.deleteServer('moji-idf')
      context.services.speedtestSettings.seed()
      expect(context.services.speedtestSettings.listServers()).toHaveLength(
        BUILTIN_SPEEDTEST_SERVERS.length - 1,
      )
      expect(context.services.speedtestSettings.restoreBuiltins().inserted).toBe(1)
      expect(context.services.speedtestSettings.server('moji-idf').name).toBe('Moji')
    } finally {
      context.close()
    }
  })

  test('CRUD, duplicate, enable, reorder, restore and reset preserve admin changes', () => {
    const context = createTestContext()
    try {
      const registry = context.services.speedtestSettings
      const created = registry.createServer(customServer())
      expect(created.id).toBe('test-server')
      expect(created.ports).toEqual([5200, 5201, 5202])
      expect(() => registry.createServer(customServer())).toThrow('already exists')
      const updated = registry.updateServer('test-server', {
        ...customServer(),
        name: 'Renamed',
        portExpression: '5300,5302-5303',
      })
      expect(updated.name).toBe('Renamed')
      expect(updated.ports).toEqual([5300, 5302, 5303])
      const copy = registry.duplicateServer('test-server')
      expect(copy.id).toBe('test-server-copy')
      expect(copy.name).toContain('copy')
      expect(registry.setEnabled(copy.id, false).enabled).toBe(false)
      const reordered = registry.reorder([copy.id, 'moji-idf'])
      expect(reordered[0]?.id).toBe(copy.id)
      expect(reordered[1]?.id).toBe('moji-idf')

      const builtin = registry.server('scaleway-vitry')
      const modified = registry.updateServer('scaleway-vitry', {
        ...builtin,
        name: 'Scaleway modified',
        portExpression: '5200',
      })
      expect(modified.name).toBe('Scaleway modified')
      registry.restoreBuiltins()
      expect(registry.server('scaleway-vitry').name).toBe('Scaleway modified')

      const reset = registry.resetRegistry()
      expect(reset.servers).toBe(BUILTIN_SPEEDTEST_SERVERS.length)
      expect(registry.listServers().some((server) => server.id === 'test-server')).toBe(false)
      expect(registry.server('scaleway-vitry').name).toBe('Scaleway IPv4')
      expect(() => registry.reorder(['missing'])).toThrow('Unknown server')
    } finally {
      context.close()
    }
  })

  test('validates registry host, ports, transports and UDP bitrate', () => {
    const context = createTestContext()
    try {
      const registry = context.services.speedtestSettings
      expect(() =>
        registry.createServer(customServer({ host: ' metadata.google.internal ' })),
      ).toThrow()
      expect(() => registry.createServer(customServer({ portExpression: '5200-5100' }))).toThrow()
      expect(() => registry.createServer(customServer({ country: 'France' }))).toThrow()
      expect(() => registry.createServer(customServer({ transports: ['udp'] }))).toThrow('bitrate')
      const udp = registry.createServer(
        customServer({ id: 'udp-server', transports: ['udp'], maxBitrateMbps: 100 }),
      )
      expect(udp.transports).toEqual(['udp'])
    } finally {
      context.close()
    }
  })
})

describe('speedtest service', () => {
  test('starts a fallback-capable external iperf3 test with ordered candidates', () => {
    const context = createTestContext()
    try {
      const machine = enrollMachine(context)
      online(context, machine.machineId)
      const dto = begin(context, machine.machineId)
      expect(dto.status).toBe('queued')
      expect(dto.targetKind).toBe('external-iperf3')
      expect(dto.provider).toBe('external-iperf3')
      expect(dto.serverId).toBe('moji-idf')
      expect(dto.transport).toBe('tcp')
      expect(dto.targetHost).toBe('iperf3.moji.fr')
      expect(dto.mode).toBe('iperf3')
      expect(dto.downloadDurationSeconds).toBe(10)
      expect(dto.uploadDurationSeconds).toBe(10)
      expect(dto.requestedStreams).toBe(4)
      expect(dto.estimatedTrafficBytes).toBeGreaterThan(0)
      expect(dto.configSnapshot?.candidates.length).toBe(3)
      expect(dto.configSnapshot?.serverSelection).toBe('automatic')
      expect(dto.configSnapshot?.maxEstimatedTrafficBytes).toBe(
        DEFAULT_SPEEDTEST_SETTINGS.maxEstimatedTrafficBytes,
      )

      const command = context.services.db
        .select()
        .from(agentCommands)
        .where(eq(agentCommands.id, dto.id))
        .get()
      const payload = command?.payload ?? {}
      expect(payload.mode).toBe('iperf3')
      expect(payload.transport).toBe('tcp')
      expect(Array.isArray(payload.candidates)).toBe(true)
      expect((payload.candidates as unknown[]).length).toBe(3)
      expect(payload.portStrategy).toBe('randomized')
      expect(payload.downloadDurationSeconds).toBe(10)
      expect(payload.warmupSeconds).toBe(2)
      expect(payload.streams).toBe(4)
      expect(payload.selectionDeadlineMs).toBe(45_000)
      expect(payload.targetHost).toBeUndefined()

      expect(() => begin(context, machine.machineId)).toThrow('already running')

      context.services.db
        .update(machines)
        .set({ status: 'offline' })
        .where(eq(machines.id, machine.machineId))
        .run()
      expect(() => begin(context, machine.machineId)).toThrow('must be online')

      online(context, machine.machineId, ['commands'])
      expect(() => begin(context, machine.machineId)).toThrow('does not advertise')

      context.services.db
        .update(machines)
        .set({ monitoringEnabled: false })
        .where(eq(machines.id, machine.machineId))
        .run()
      online(context, machine.machineId)
      expect(() => begin(context, machine.machineId)).toThrow('monitoring is disabled')
      context.services.db
        .update(machines)
        .set({ monitoringEnabled: true })
        .where(eq(machines.id, machine.machineId))
        .run()

      Object.assign(context.services.config, { speedtestEnabled: false })
      expect(() => begin(context, machine.machineId)).toThrow('disabled')
    } finally {
      context.close()
    }
  })

  test('rejects speedtest starts when the agent does not accept commands', () => {
    const context = createTestContext()
    try {
      const machine = enrollMachine(context)
      online(context, machine.machineId, ['speedtest'])
      expect(() => begin(context, machine.machineId)).toThrow('does not accept commands')
    } finally {
      context.close()
    }
  })

  test('keeps a legacy single-target payload for older agents', () => {
    const context = createTestContext()
    try {
      const machine = enrollMachine(context)
      online(context, machine.machineId, ['commands', 'speedtest'])
      const dto = begin(context, machine.machineId)
      const command = context.services.db
        .select()
        .from(agentCommands)
        .where(eq(agentCommands.id, dto.id))
        .get()
      expect(command?.payload.targetHost).toBe('iperf3.moji.fr')
      expect(command?.payload.targetPort).toBe(5200)
      expect(command?.payload.candidates).toBeUndefined()
      expect(command?.payload.retry).toBeUndefined()
      expect(dto.configSnapshot?.candidates.length).toBe(3)
    } finally {
      context.close()
    }
  })

  test('applies global, machine and explicit precedence while clamping safety limits', () => {
    const context = createTestContext()
    try {
      const machine = enrollMachine(context)
      online(context, machine.machineId)
      globalSettings(context, {
        downloadDurationSeconds: 8,
        uploadDurationSeconds: 7,
        warmupSeconds: 1,
        streams: 4,
        maxStreams: 4,
        maxDurationSeconds: 4,
        serverSelection: 'manual',
        preferredServerId: 'milkywan-croissy',
        manualServerFallback: false,
      })
      context.services.speedtestSettings.saveMachineDefaults(
        machine.machineId,
        { streams: 8, downloadDurationSeconds: 5, preferredServerId: 'scaleway-vitry' },
        'admin',
      )
      expect(context.services.speedtests.preview(machine.machineId, {}).settings.streams).toBe(4)
      const dto = begin(context, machine.machineId, { streams: 3, downloadDurationSeconds: 3 })
      expect(dto.serverId).toBe('scaleway-vitry')
      expect(dto.configSnapshot?.candidates).toHaveLength(1)
      expect(dto.configSnapshot?.downloadDurationSeconds).toBe(3)
      expect(dto.configSnapshot?.uploadDurationSeconds).toBe(4)
      expect(dto.configSnapshot?.streams).toBe(3)
      expect(dto.configSnapshot?.maxStreams).toBe(4)
      const command = context.services.db
        .select()
        .from(agentCommands)
        .where(eq(agentCommands.id, dto.id))
        .get()
      expect(command?.payload.streams).toBe(3)
      expect(command?.payload.downloadDurationSeconds).toBe(3)
      expect(command?.payload.uploadDurationSeconds).toBe(4)
      expect(
        (command?.payload.candidates as Array<{ serverId: string }> | undefined)?.[0]?.serverId,
      ).toBe('scaleway-vitry')
    } finally {
      context.close()
    }
  })

  test('orders automatic candidates and applies transport, IP and manual filters', () => {
    const context = createTestContext()
    try {
      const machine = enrollMachine(context)
      online(context, machine.machineId)
      globalSettings(context, { preferredRegion: 'Germany', maxServersAttempted: 3 })
      const preview = context.services.speedtests.preview(machine.machineId, {})
      expect(preview.candidates[0]?.serverId).toBe('wilhelm-tel')
      expect(preview.candidates).toHaveLength(3)

      globalSettings(context, {
        serverSelection: 'manual',
        preferredServerId: 'fiberby-copenhagen',
        manualServerFallback: false,
      })
      const manual = context.services.speedtests.preview(machine.machineId, {})
      expect(manual.candidates.map((candidate) => candidate.serverId)).toEqual([
        'fiberby-copenhagen',
      ])

      globalSettings(context, {
        serverSelection: 'automatic',
        preferredServerId: null,
        transport: 'udp',
        maxAggregateBitrateMbps: 100,
      })
      expect(() => context.services.speedtests.preview(machine.machineId, {})).toThrow(
        'No enabled speedtest server',
      )

      globalSettings(context, {
        transport: 'tcp',
        ipVersion: '6',
        maxServersAttempted: 5,
      })
      const ipv6 = context.services.speedtests.preview(machine.machineId, {})
      expect(
        ipv6.candidates.every((candidate) => candidate.serverId === 'scaleway-vitry-ipv6'),
      ).toBe(true)
    } finally {
      context.close()
    }
  })

  test('accepts legacy provider ids, port expressions, custom targets and internal HTTP', () => {
    const context = createTestContext()
    try {
      const machine = enrollMachine(context)
      online(context, machine.machineId)

      const manual = begin(context, machine.machineId, {
        provider: 'milkywan-croissy',
        portExpression: '9210,9205-9206',
      })
      expect(manual.serverId).toBe('milkywan-croissy')
      expect(manual.targetHost).toBe('speedtest.milkywan.fr')
      const payload = context.services.db
        .select()
        .from(agentCommands)
        .where(eq(agentCommands.id, manual.id))
        .get()?.payload
      expect((payload?.candidates as Array<{ ports: number[] }> | undefined)?.[0]?.ports).toEqual([
        9210, 9205, 9206,
      ])
      finish(context, machine.machineId, manual.id)

      expect(() =>
        begin(context, machine.machineId, {
          provider: 'milkywan-croissy',
          portExpression: '6000',
        }),
      ).toThrow('not published')

      const custom = begin(context, machine.machineId, {
        provider: 'custom',
        host: 'speed.example.net',
        portExpression: '5200-5202',
      })
      expect(custom.targetKind).toBe('custom')
      expect(custom.provider).toBe('external-iperf3')
      expect(custom.serverId).toBe('custom')
      expect(custom.targetHost).toBe('speed.example.net')
      finish(context, machine.machineId, custom.id)

      const http = begin(context, machine.machineId, { mode: 'http' })
      expect(http.targetKind).toBe('monitoring-server')
      expect(http.provider).toBe('internal-http')
      expect(http.mode).toBe('http')
      expect(http.estimatedTrafficBytes).toBeLessThan(200 * 1024 * 1024)
      finish(context, machine.machineId, http.id)

      expect(() => begin(context, machine.machineId, { durationSeconds: 2 })).toThrow('duration')
      expect(() => begin(context, machine.machineId, { mode: 'ftp' })).toThrow('mode must be')
    } finally {
      context.close()
    }
  })

  test('relays selection attempts, persists actual server/ports and final metrics', () => {
    const context = createTestContext()
    try {
      const machine = enrollMachine(context)
      online(context, machine.machineId)
      const events: string[] = []
      context.services.bus.on('speedtest.updated', ({ test }) => {
        events.push(`${test.status}:${test.phase}`)
      })
      const dto = begin(context, machine.machineId)
      context.services.speedtests.ingest(
        machine.machineId,
        progress(dto.id, {
          phase: 'selecting',
          progress: 0.01,
          currentMbps: null,
          bytes: 0,
          serverId: 'milkywan-croissy',
          serverName: 'MilkyWan',
          serverHost: 'speedtest.milkywan.fr',
          currentPort: 9210,
          attempt: 1,
          maxAttempts: 10,
          attempts: [
            {
              serverId: 'milkywan-croissy',
              serverName: 'MilkyWan',
              host: 'speedtest.milkywan.fr',
              port: 9210,
              phase: 'selecting',
              reason: 'Busy',
              code: 'SERVER_BUSY',
              at: Date.now(),
              connected: false,
            },
          ],
        }),
      )
      const selecting = context.services.speedtests.get(dto.id)
      expect(selecting.status).toBe('running')
      expect(selecting.phase).toBe('selecting')
      expect(selecting.attempts).toHaveLength(1)
      expect(selecting.attempts[0]?.code).toBe('SERVER_BUSY')

      context.services.speedtests.ingest(
        machine.machineId,
        progress(dto.id, {
          phase: 'download',
          progress: 0.4,
          downloadPort: 9211,
          resolvedIp: '203.0.113.10',
        }),
      )
      context.services.speedtests.ingest(
        machine.machineId,
        progress(dto.id, {
          phase: 'complete',
          progress: 1,
          currentMbps: null,
          downloadMbps: 118.4,
          uploadMbps: 39.2,
          latencyMs: 17.5,
          jitterMs: 1.2,
          bytes: 2_000_000,
          serverId: 'milkywan-croissy',
          serverName: 'MilkyWan',
          serverHost: 'speedtest.milkywan.fr',
          resolvedIp: '203.0.113.10',
          downloadPort: 9211,
          uploadPort: 9212,
          effectiveStreams: 4,
          selectionMs: 850,
          actualDownloadDurationMs: 10_000,
          actualUploadDurationMs: 10_000,
          attempts: [
            {
              serverId: 'milkywan-croissy',
              serverName: 'MilkyWan',
              host: 'speedtest.milkywan.fr',
              port: 9211,
              phase: 'download',
              reason: 'Connected',
              code: null,
              at: Date.now(),
              connected: true,
            },
          ],
          serverFallbacks: [],
        }),
      )
      const finished = context.services.speedtests.get(dto.id)
      expect(finished.status).toBe('completed')
      expect(finished.live).toBe(false)
      expect(finished.downloadMbps).toBe(118.4)
      expect(finished.uploadMbps).toBe(39.2)
      expect(finished.serverId).toBe('milkywan-croissy')
      expect(finished.serverName).toBe('MilkyWan')
      expect(finished.resolvedIp).toBe('203.0.113.10')
      expect(finished.downloadPort).toBe(9211)
      expect(finished.uploadPort).toBe(9212)
      expect(finished.effectiveStreams).toBe(4)
      expect(finished.selectionMs).toBe(850)
      expect(finished.errorCode).toBeNull()
      expect(finished.configSnapshot?.serverId).toBe('moji-idf')
      expect(finished.attempts.length).toBeGreaterThan(0)
      expect(events.at(-1)).toBe('completed:complete')

      const row = context.services.db
        .select()
        .from(speedTests)
        .where(eq(speedTests.id, dto.id))
        .get()
      expect(row?.serverId).toBe('milkywan-croissy')
      expect(row?.downloadPort).toBe(9211)
      expect(row?.uploadPort).toBe(9212)
      expect(row?.resolvedIp).toBe('203.0.113.10')
      expect(row?.connectionAttempts.length).toBeGreaterThan(0)
      expect(row?.configSnapshot).not.toBeNull()
    } finally {
      context.close()
    }
  })

  test('does not finalize a retryable busy port while attempts remain', () => {
    const context = createTestContext()
    try {
      const machine = enrollMachine(context)
      online(context, machine.machineId)
      const dto = begin(context, machine.machineId)
      context.services.speedtests.ingest(
        machine.machineId,
        progress(dto.id, {
          phase: 'failed',
          progress: 1,
          currentMbps: null,
          error: 'server is busy',
          errorCode: 'SERVER_BUSY',
          attempt: 1,
          maxAttempts: 5,
        }),
      )
      const stillRunning = context.services.speedtests.get(dto.id)
      expect(stillRunning.status).toBe('running')
      expect(stillRunning.phase).toBe('selecting')
      finish(context, machine.machineId, dto.id)
      const completed = context.services.speedtests.get(dto.id)
      expect(completed.status).toBe('completed')
      expect(completed.errorCode).toBeNull()
    } finally {
      context.close()
    }
  })

  test('maps command failure, cancellation and stale deadlines to terminal states', async () => {
    const context = createTestContext()
    try {
      const machine = enrollMachine(context)
      online(context, machine.machineId)

      const failed = begin(context, machine.machineId)
      expect(
        context.services.commands.complete(
          machine.machineId,
          failed.id,
          false,
          null,
          'Agent did not acknowledge the command before its deadline',
        ),
      ).toBe(true)
      expect(context.services.speedtests.get(failed.id).status).toBe('timed_out')
      expect(context.services.speedtests.get(failed.id).errorCode).toBe('TEST_TIMEOUT')

      const expired = begin(context, machine.machineId)
      context.services.db
        .update(speedTests)
        .set({ expiresAt: Date.now() - 1_000 })
        .where(eq(speedTests.id, expired.id))
        .run()
      expect(context.services.speedtests.expireStale()).toBe(1)
      expect(context.services.speedtests.get(expired.id).status).toBe('timed_out')

      const cancelled = begin(context, machine.machineId)
      const cancelDto = context.services.speedtests.cancel(machine.machineId, cancelled.id, 'admin')
      expect(cancelDto.status).toBe('cancel_requested')
      const cancelCommand = context.services.db
        .select()
        .from(agentCommands)
        .where(eq(agentCommands.kind, 'speedtest_cancel'))
        .get()
      expect(cancelCommand?.payload.testId).toBe(cancelled.id)
      expect(
        context.services.commands.complete(
          machine.machineId,
          cancelCommand?.id ?? '',
          true,
          { cancelled: true },
          null,
        ),
      ).toBe(true)
      const cancelledDto = context.services.speedtests.get(cancelled.id)
      expect(cancelledDto.status).toBe('cancelled')
      expect(cancelledDto.errorCode).toBe('CANCELLED')
    } finally {
      context.close()
    }
  })

  test('enforces high-bandwidth confirmation, traffic limits, concurrency, cooldown and budget', () => {
    const context = createTestContext()
    try {
      const machine = enrollMachine(context)
      online(context, machine.machineId)
      expect(() =>
        context.services.speedtests.begin({ machineId: machine.machineId, actor: 'admin' }),
      ).toThrow('confirm the high-bandwidth')
      const started = begin(context, machine.machineId)
      finish(context, machine.machineId, started.id)

      globalSettings(context, {
        highBandwidthThresholdBytes: 0,
        maxEstimatedTrafficBytes: 1024 * 1024,
      })
      expect(() => begin(context, machine.machineId)).toThrow('exceeds the configured maximum')

      globalSettings(context, {
        maxEstimatedTrafficBytes: 400 * 1024 ** 3,
        highBandwidthThresholdBytes: 50 * 1024 ** 3,
        maxConcurrentTests: 1,
        minCooldownSeconds: 0,
        dailyTrafficBudgetBytes: null,
      })
      const second = enrollMachine(context)
      online(context, second.machineId)
      const firstActive = begin(context, machine.machineId)
      expect(() => begin(context, second.machineId)).toThrow('At most 1 speedtests')
      finish(context, machine.machineId, firstActive.id)

      globalSettings(context, { minCooldownSeconds: 3600 })
      expect(() => begin(context, machine.machineId)).toThrow('Wait 3600 seconds')
      finish(context, second.machineId, begin(context, second.machineId).id)
      globalSettings(context, { minCooldownSeconds: 0, dailyTrafficBudgetBytes: 1 })
      expect(() => begin(context, machine.machineId)).toThrow('daily speedtest traffic budget')
    } finally {
      context.close()
    }
  })

  test('enforces custom target security and trusted private policy', () => {
    const context = createTestContext()
    try {
      const machine = enrollMachine(context)
      online(context, machine.machineId)
      expect(() =>
        begin(context, machine.machineId, {
          provider: 'custom',
          host: '127.0.0.1',
          portExpression: '5200',
        }),
      ).toThrow('private or reserved')
      expect(() =>
        begin(context, machine.machineId, {
          provider: 'custom',
          host: 'metadata.google.internal',
          portExpression: '80',
        }),
      ).toThrow('local or metadata')

      globalSettings(context, {
        allowPrivateTargets: true,
        trustedPrivateCidrs: ['127.0.0.0/8'],
      })
      const allowed = begin(context, machine.machineId, {
        provider: 'custom',
        host: '127.0.0.1',
        portExpression: '5200',
      })
      expect(allowed.targetKind).toBe('custom')
      finish(context, machine.machineId, allowed.id)

      expect(() =>
        begin(context, machine.machineId, {
          provider: 'custom',
          host: '169.254.169.254',
          portExpression: '80',
        }),
      ).toThrow('cloud metadata')

      globalSettings(context, { trustedPrivateCidrs: ['10.0.0.0/8'] })
      expect(() =>
        begin(context, machine.machineId, {
          provider: 'custom',
          host: '127.0.0.1',
          portExpression: '5200',
        }),
      ).toThrow('outside the configured trusted private ranges')

      globalSettings(context, { allowCustomTargets: false })
      expect(() =>
        begin(context, machine.machineId, {
          provider: 'custom',
          host: 'speed.example.net',
          portExpression: '5200',
        }),
      ).toThrow('disabled')
    } finally {
      context.close()
    }
  })

  test('keeps history understandable after a server rename and delete', () => {
    const context = createTestContext()
    try {
      const machine = enrollMachine(context)
      online(context, machine.machineId)
      const dto = begin(context, machine.machineId, {
        provider: 'milkywan-croissy',
        portExpression: '9210',
      })
      finish(context, machine.machineId, dto.id, {
        serverId: 'milkywan-croissy',
        serverName: 'MilkyWan',
        serverHost: 'speedtest.milkywan.fr',
        downloadPort: 9210,
        uploadPort: 9210,
      })
      const registry = context.services.speedtestSettings
      const server = registry.server('milkywan-croissy')
      registry.updateServer('milkywan-croissy', {
        ...server,
        name: 'MilkyWan renamed',
      })
      registry.deleteServer('milkywan-croissy')
      const history = context.services.speedtests.recent(machine.machineId)
      expect(history[0]?.serverName).toBe('MilkyWan')
      expect(history[0]?.configSnapshot?.serverName).toBe('MilkyWan')
      expect(history[0]?.targetHost).toBe('speedtest.milkywan.fr')
      expect(context.services.speedtestSettings.global().preferredServerId).not.toBe(
        'milkywan-croissy',
      )
    } finally {
      context.close()
    }
  })
})

describe('speedtest HTTP API', () => {
  test('enforces authentication, role, validation, rate limiting and audit', async () => {
    const context = createTestContext()
    try {
      const machine = enrollMachine(context)
      online(context, machine.machineId)
      const path = `/api/v1/machines/${machine.machineId}/speedtests`

      const unauthenticated = await appFor(context, null).request(path, { method: 'POST' })
      expect(unauthenticated.status).toBe(401)

      const viewer = await appFor(context, 'viewer').request(path, { method: 'POST' })
      expect(viewer.status).toBe(403)

      const admin = appFor(context, 'admin')
      const invalidBody = await admin.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ unexpected: true }),
      })
      expect(invalidBody.status).toBe(400)

      const missing = await admin.request(
        '/api/v1/machines/00000000-0000-4000-8000-000000000000/speedtests',
        { method: 'POST' },
      )
      expect(missing.status).toBe(404)

      const body = JSON.stringify({ confirmHighBandwidth: true })
      const first = await admin.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      })
      expect(first.status).toBe(202)
      const created = (await first.json()) as { id: string }
      expect(created.id).toBeString()

      const second = await admin.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      })
      expect(second.status).toBe(409)
      const third = await admin.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      })
      expect(third.status).toBe(409)
      const limited = await admin.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      })
      expect(limited.status).toBe(429)
      expect(limited.headers.get('retry-after')).toBeString()

      const list = await appFor(context, 'viewer').request(path)
      expect(list.status).toBe(200)
      expect(((await list.json()) as unknown[]).length).toBe(1)

      const preview = await appFor(context, 'viewer').request(`${path}/preview`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
      expect(preview.status).toBe(200)
      const previewBody = (await preview.json()) as { candidates: unknown[] }
      expect(previewBody.candidates.length).toBeGreaterThan(0)

      const cancelViewer = await appFor(context, 'viewer').request(`${path}/${created.id}/cancel`, {
        method: 'POST',
      })
      expect(cancelViewer.status).toBe(403)
      const cancelAdmin = await appFor(context, 'admin').request(`${path}/${created.id}/cancel`, {
        method: 'POST',
      })
      expect(cancelAdmin.status).toBe(200)

      const events = context.services.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, 'speedtest.start'))
        .all()
      expect(events).toHaveLength(1)
      expect(events[0]?.actorId).toBe('user-admin')
      const cancelEvents = context.services.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, 'speedtest.cancel'))
        .all()
      expect(cancelEvents).toHaveLength(1)
    } finally {
      context.close()
    }
  })

  test('validates provider, port expression, duration and custom target metadata', async () => {
    const context = createTestContext()
    try {
      const machine = enrollMachine(context)
      online(context, machine.machineId)
      const path = `/api/v1/machines/${machine.machineId}/speedtests`
      const admin = appFor(context, 'admin')
      const post = (body: unknown) =>
        admin.request(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ confirmHighBandwidth: true, ...(body as object) }),
        })

      const invalidPort = await post({ provider: 'scaleway-vitry', portExpression: '6000' })
      expect(invalidPort.status).toBe(422)
      expect(((await invalidPort.json()) as { error: { code: string } }).error.code).toBe(
        'invalid_port',
      )

      const invalidDuration = await post({ durationSeconds: 2 })
      expect(invalidDuration.status).toBe(400)

      const valid = await post({
        provider: 'milkywan-croissy',
        portExpression: '9210,9205-9206',
        durationSeconds: 12,
      })
      expect(valid.status).toBe(202)
      const created = (await valid.json()) as {
        provider: string
        serverId: string
        targetHost: string
        durationSeconds: number
        mode: string
        targetKind: string
        configSnapshot: { candidates: Array<{ ports: number[] }> }
      }
      expect(created.provider).toBe('external-iperf3')
      expect(created.serverId).toBe('milkywan-croissy')
      expect(created.targetHost).toBe('speedtest.milkywan.fr')
      expect(created.durationSeconds).toBe(12)
      expect(created.mode).toBe('iperf3')
      expect(created.targetKind).toBe('external-iperf3')
      expect(created.configSnapshot.candidates[0]?.ports).toEqual([9210, 9205, 9206])
    } finally {
      context.close()
    }
  })

  test('manages speedtest settings, the registry and machine defaults', async () => {
    const context = createTestContext()
    try {
      const machine = enrollMachine(context)
      online(context, machine.machineId)
      const admin = appFor(context, 'admin')
      const viewer = appFor(context, 'viewer')

      const settingsView = await viewer.request('/api/v1/settings')
      expect(settingsView.status).toBe(200)
      const settingsBody = (await settingsView.json()) as {
        speedtest: SpeedtestSettingsDTO
      }
      expect(settingsBody.speedtest.provider).toBe('external-iperf3')
      expect(settingsBody.speedtest.retry.portStrategy).toBe('randomized')

      const viewerPatch = await viewer.request('/api/v1/settings/speedtest', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ streams: 8 }),
      })
      expect(viewerPatch.status).toBe(403)
      const adminPatch = await admin.request('/api/v1/settings/speedtest', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          streams: 8,
          retry: { maxPortAttempts: 12 },
          serverSelection: 'automatic',
        }),
      })
      expect(adminPatch.status).toBe(200)
      const patched = (await adminPatch.json()) as SpeedtestSettingsDTO
      expect(patched.streams).toBe(8)
      expect(patched.retry.maxPortAttempts).toBe(12)
      expect(patched.retry.portStrategy).toBe('randomized')

      const viewerCreate = await viewer.request('/api/v1/speedtest/servers', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(customServer({ id: 'api-server' })),
      })
      expect(viewerCreate.status).toBe(403)
      const adminCreate = await admin.request('/api/v1/speedtest/servers', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(customServer({ id: 'api-server' })),
      })
      expect(adminCreate.status).toBe(201)
      const list = await viewer.request('/api/v1/speedtest/servers')
      expect(((await list.json()) as unknown[]).length).toBe(BUILTIN_SPEEDTEST_SERVERS.length + 1)
      const reorder = await admin.request('/api/v1/speedtest/servers/reorder', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ids: ['api-server', 'moji-idf'] }),
      })
      expect(reorder.status).toBe(200)
      const createdList = (await reorder.json()) as Array<{ id: string }>
      expect(createdList[0]?.id).toBe('api-server')

      const defaultsView = await viewer.request(
        `/api/v1/machines/${machine.machineId}/speedtest-defaults`,
      )
      expect(defaultsView.status).toBe(200)
      const defaultsPatch = await admin.request(
        `/api/v1/machines/${machine.machineId}/speedtest-defaults`,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ streams: 2, downloadDurationSeconds: 5 }),
        },
      )
      expect(defaultsPatch.status).toBe(200)
      const defaults = (await defaultsPatch.json()) as {
        overrides: { streams: number; downloadDurationSeconds: number }
      }
      expect(defaults.overrides.streams).toBe(2)
      expect(defaults.overrides.downloadDurationSeconds).toBe(5)

      for (const body of ['{}', '{"confirm":"reset"}', 'null', '[]', '{']) {
        const resetDenied = await admin.request('/api/v1/speedtest/servers/reset', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
        })
        expect(resetDenied.status).toBe(400)
        expect(await resetDenied.json()).toMatchObject({ error: { code: 'confirmation_required' } })
      }
      const beforeReset = await viewer.request('/api/v1/speedtest/servers')
      expect(((await beforeReset.json()) as unknown[]).length).toBe(
        BUILTIN_SPEEDTEST_SERVERS.length + 1,
      )
      const reset = await admin.request('/api/v1/speedtest/servers/reset', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirm: 'RESET', extra: true }),
      })
      expect(reset.status).toBe(200)
      const afterReset = await viewer.request('/api/v1/speedtest/servers')
      expect(((await afterReset.json()) as unknown[]).length).toBe(BUILTIN_SPEEDTEST_SERVERS.length)
    } finally {
      context.close()
    }
  })

  test('probes connectivity from an agent and exposes recent results', async () => {
    const context = createTestContext()
    try {
      const machine = enrollMachine(context)
      online(context, machine.machineId)
      const admin = appFor(context, 'admin')
      const probe = await admin.request('/api/v1/speedtest/servers/moji-idf/probe', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ machineId: machine.machineId }),
      })
      expect(probe.status).toBe(202)
      const command = context.services.db
        .select()
        .from(agentCommands)
        .where(eq(agentCommands.kind, 'speedtest_probe'))
        .get()
      expect(command?.payload.serverId).toBe('moji-idf')
      expect(((command?.payload.ports ?? []) as number[]).length).toBe(10)

      context.services.commands.complete(
        machine.machineId,
        command?.id ?? '',
        true,
        {
          serverId: 'moji-idf',
          host: 'iperf3.moji.fr',
          results: [{ port: 5200, connected: true }],
        },
        null,
      )
      const results = await appFor(context, 'viewer').request(
        '/api/v1/speedtest/servers/moji-idf/probes',
      )
      expect(results.status).toBe(200)
      const entries = (await results.json()) as Array<{ result: unknown }>
      expect(entries).toHaveLength(1)
      expect(entries[0]?.result).toBeTruthy()
    } finally {
      context.close()
    }
  })

  test('ticket-gated internal HTTP transfer endpoints remain bounded', async () => {
    const context = createTestContext()
    try {
      Object.assign(context.services.config, {
        speedtestDownloadDurationMs: 500,
        speedtestMaxDownloadBytes: 4 * 1024,
        speedtestUploadDurationMs: 500,
        speedtestMaxUploadBytes: 8 * 1024,
      })
      const machine = enrollMachine(context)
      online(context, machine.machineId)
      const dto = context.services.speedtests.begin({
        machineId: machine.machineId,
        actor: 'admin',
        mode: 'http',
      })
      expect(dto.targetKind).toBe('monitoring-server')
      expect(dto.provider).toBe('internal-http')
      expect(dto.mode).toBe('http')
      const command = context.services.db
        .select()
        .from(agentCommands)
        .where(eq(agentCommands.id, dto.id))
        .get()
      const payload = command?.payload ?? {}
      const handler = createSpeedtestTransferHandler(
        context.services.speedtests,
        context.services.logger,
      )
      const latencyUrl = new URL(String(payload.latencyUrl))
      const downloadUrl = new URL(String(payload.downloadUrl))
      const uploadUrl = new URL(String(payload.uploadUrl))

      const denied = await handler(
        new Request(downloadUrl.toString().replace(/token=[^&]+/, 'token=wrong')),
      )
      expect(denied.status).toBe(403)

      const latency = await handler(new Request(latencyUrl))
      expect(latency.status).toBe(200)
      expect(await latency.text()).toContain('ok')

      const download = await handler(new Request(downloadUrl))
      expect(download.status).toBe(200)
      const body = await download.arrayBuffer()
      expect(body.byteLength).toBeGreaterThan(0)
      expect(body.byteLength).toBeLessThanOrEqual(4 * 1024)

      const upload = await handler(
        new Request(uploadUrl, { method: 'POST', body: new Uint8Array(2048) }),
      )
      expect(upload.status).toBe(200)
      expect(((await upload.json()) as { bytes: number }).bytes).toBe(2048)

      context.services.speedtests.ingest(
        machine.machineId,
        progress(dto.id, {
          phase: 'complete',
          progress: 1,
          currentMbps: null,
          downloadMbps: 88,
          uploadMbps: 21,
          bytes: 4_096,
        }),
      )
      const after = await handler(new Request(downloadUrl))
      expect(after.status).toBe(403)

      const old = Date.now() - 400 * 86_400_000
      context.services.db
        .insert(speedTests)
        .values({
          id: crypto.randomUUID(),
          machineId: machine.machineId,
          status: 'completed',
          phase: 'complete',
          target: 'old',
          requestedBy: 'admin',
          createdAt: old,
          expiresAt: old + 30_000,
          finishedAt: old + 10_000,
          updatedAt: old + 10_000,
        })
        .run()
      const report = await context.services.retention.run()
      expect(report.speedtestsDeleted).toBeGreaterThanOrEqual(1)
    } finally {
      context.close()
    }
  })
})
