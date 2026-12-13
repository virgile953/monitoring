import { describe, expect, test } from 'bun:test'
import type { SpeedtestProgressMessage } from '@monitoring/protocol'
import { eq } from 'drizzle-orm'
import { createApp } from '../apps/server/src/app.ts'
import type { Auth } from '../apps/server/src/auth/config.ts'
import { createSpeedtestTransferHandler } from '../apps/server/src/speedtest-transfer.ts'
import { agentCommands, auditEvents, machines, speedTests } from '../packages/database/src/index.ts'
import { createTestContext, enrollMachine, type TestContext } from './helpers.ts'

function online(
  context: TestContext,
  machineId: string,
  capabilities: string[] = ['commands', 'speedtest'],
) {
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
  error: string | null = null,
): void {
  context.services.speedtests.ingest(
    machineId,
    progress(testId, {
      phase: error ? 'failed' : 'complete',
      progress: 1,
      currentMbps: null,
      downloadMbps: 100,
      uploadMbps: 20,
      latencyMs: 18,
      jitterMs: 2,
      error,
    }),
  )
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

describe('speedtest service', () => {
  test('starts one durable external iperf3 test per machine and enqueues a scoped command', () => {
    const context = createTestContext()
    try {
      const machine = enrollMachine(context)
      online(context, machine.machineId)
      const dto = context.services.speedtests.begin({
        machineId: machine.machineId,
        actor: 'admin',
      })
      expect(dto.status).toBe('queued')
      expect(dto.targetKind).toBe('external-iperf3')
      expect(dto.provider).toBe('scaleway-vitry')
      expect(dto.targetHost).toBe('ping.online.net')
      expect(dto.targetPort).toBe(5200)
      expect(dto.durationSeconds).toBe(10)
      expect(dto.mode).toBe('iperf3')
      expect(dto.target).toContain('Scaleway – Vitry')
      expect(dto.target).toContain('ping.online.net:5200')
      expect(dto.limits.latencyProbes).toBe(6)
      expect(dto.limits.defaultDurationSeconds).toBe(10)

      const row = context.services.db
        .select()
        .from(speedTests)
        .where(eq(speedTests.id, dto.id))
        .get()
      expect(row?.status).toBe('queued')
      expect(row?.provider).toBe('scaleway-vitry')
      expect(row?.targetHost).toBe('ping.online.net')
      expect(row?.targetPort).toBe(5200)
      expect(row?.durationSeconds).toBe(10)
      expect(row?.mode).toBe('iperf3')
      const command = context.services.db
        .select()
        .from(agentCommands)
        .where(eq(agentCommands.id, dto.id))
        .get()
      expect(command?.kind).toBe('speedtest_start')
      expect(command?.payload.testId).toBe(dto.id)
      expect(command?.payload.mode).toBe('iperf3')
      expect(command?.payload.targetHost).toBe('ping.online.net')
      expect(command?.payload.targetPort).toBe(5200)
      expect(command?.payload.durationSeconds).toBe(10)
      expect(command?.payload.downloadUrl).toBeUndefined()

      expect(() =>
        context.services.speedtests.begin({ machineId: machine.machineId, actor: 'admin' }),
      ).toThrow('already running')

      context.services.db
        .update(machines)
        .set({ status: 'offline' })
        .where(eq(machines.id, machine.machineId))
        .run()
      expect(() =>
        context.services.speedtests.begin({ machineId: machine.machineId, actor: 'admin' }),
      ).toThrow('must be online')

      online(context, machine.machineId, ['commands'])
      expect(() =>
        context.services.speedtests.begin({ machineId: machine.machineId, actor: 'admin' }),
      ).toThrow('does not advertise the speedtest capability')

      context.services.db
        .update(machines)
        .set({ monitoringEnabled: false })
        .where(eq(machines.id, machine.machineId))
        .run()
      online(context, machine.machineId)
      expect(() =>
        context.services.speedtests.begin({ machineId: machine.machineId, actor: 'admin' }),
      ).toThrow('monitoring is disabled')
      context.services.db
        .update(machines)
        .set({ monitoringEnabled: true })
        .where(eq(machines.id, machine.machineId))
        .run()

      Object.assign(context.services.config, { speedtestEnabled: false })
      expect(() =>
        context.services.speedtests.begin({ machineId: machine.machineId, actor: 'admin' }),
      ).toThrow('disabled')
    } finally {
      context.close()
    }
  })

  test('validates provider ports, custom targets and duration metadata', () => {
    const context = createTestContext()
    try {
      const machine = enrollMachine(context)
      online(context, machine.machineId)

      const moji = context.services.speedtests.begin({
        machineId: machine.machineId,
        actor: 'admin',
        provider: 'moji-idf',
        port: 5210,
        durationSeconds: 15,
      })
      expect(moji.targetKind).toBe('external-iperf3')
      expect(moji.provider).toBe('moji-idf')
      expect(moji.targetHost).toBe('iperf3.moji.fr')
      expect(moji.targetPort).toBe(5210)
      expect(moji.durationSeconds).toBe(15)
      const mojiCommand = context.services.db
        .select()
        .from(agentCommands)
        .where(eq(agentCommands.id, moji.id))
        .get()
      expect(mojiCommand?.payload.targetHost).toBe('iperf3.moji.fr')
      expect(mojiCommand?.payload.targetPort).toBe(5210)
      expect(mojiCommand?.payload.durationSeconds).toBe(15)
      finish(context, machine.machineId, moji.id)

      const custom = context.services.speedtests.begin({
        machineId: machine.machineId,
        actor: 'admin',
        provider: 'custom',
        host: 'speed.example.net',
        port: 5200,
        durationSeconds: 5,
      })
      expect(custom.targetKind).toBe('custom')
      expect(custom.provider).toBe('custom')
      expect(custom.targetHost).toBe('speed.example.net')
      expect(custom.targetPort).toBe(5200)
      expect(custom.target).toContain('Custom server')
      finish(context, machine.machineId, custom.id)

      expect(() =>
        context.services.speedtests.begin({
          machineId: machine.machineId,
          actor: 'admin',
          provider: 'scaleway-vitry',
          port: 6000,
        }),
      ).toThrow('supports TCP ports 5200–5209')
      expect(() =>
        context.services.speedtests.begin({
          machineId: machine.machineId,
          actor: 'admin',
          provider: 'custom',
        }),
      ).toThrow('valid hostname or IP address')
      expect(() =>
        context.services.speedtests.begin({
          machineId: machine.machineId,
          actor: 'admin',
          provider: 'custom',
          host: 'bad host',
          port: 5200,
        }),
      ).toThrow('valid hostname or IP address')
      expect(() =>
        context.services.speedtests.begin({
          machineId: machine.machineId,
          actor: 'admin',
          provider: 'custom',
          host: 'speed.example.net',
        }),
      ).toThrow('TCP port between 1 and 65535')
      expect(() =>
        context.services.speedtests.begin({
          machineId: machine.machineId,
          actor: 'admin',
          durationSeconds: 2,
        }),
      ).toThrow('between 3 and 30')
      expect(() =>
        context.services.speedtests.begin({
          machineId: machine.machineId,
          actor: 'admin',
          mode: 'ftp',
        }),
      ).toThrow('mode must be')
      expect(() =>
        context.services.speedtests.begin({
          machineId: machine.machineId,
          actor: 'admin',
          provider: 'scaleway-vitry',
          host: 'example.net',
        }),
      ).toThrow('custom provider')
    } finally {
      context.close()
    }
  })

  test('starts on the selected source machine and stores results for it', () => {
    const context = createTestContext()
    try {
      const first = enrollMachine(context)
      const second = enrollMachine(context)
      online(context, first.machineId)
      online(context, second.machineId)
      const dto = context.services.speedtests.begin({
        machineId: second.machineId,
        actor: 'admin',
        provider: 'bouygues-paris',
      })
      expect(dto.machineId).toBe(second.machineId)
      const row = context.services.db
        .select()
        .from(speedTests)
        .where(eq(speedTests.id, dto.id))
        .get()
      expect(row?.machineId).toBe(second.machineId)
      const command = context.services.db
        .select()
        .from(agentCommands)
        .where(eq(agentCommands.id, dto.id))
        .get()
      expect(command?.machineId).toBe(second.machineId)
      expect(context.services.speedtests.recent(first.machineId)).toHaveLength(0)
      expect(context.services.speedtests.recent(second.machineId)).toHaveLength(1)
    } finally {
      context.close()
    }
  })

  test('persists iperf3-unavailable errors and supports HTTP compatibility mode', () => {
    const context = createTestContext()
    try {
      const machine = enrollMachine(context)
      online(context, machine.machineId)
      const dto = context.services.speedtests.begin({
        machineId: machine.machineId,
        actor: 'admin',
      })
      finish(
        context,
        machine.machineId,
        dto.id,
        'iperf3 is not installed on this machine (not found in PATH); install iperf3 to run external server speedtests',
      )
      const failed = context.services.speedtests.get(dto.id)
      expect(failed.status).toBe('failed')
      expect(failed.error).toContain('iperf3 is not installed')
      expect(failed.provider).toBe('scaleway-vitry')
    } finally {
      context.close()
    }
  })

  test('relays progress, persists final metrics and revokes the ticket', () => {
    const context = createTestContext()
    try {
      const machine = enrollMachine(context)
      online(context, machine.machineId)
      const events: string[] = []
      context.services.bus.on('speedtest.updated', ({ test }) => {
        events.push(`${test.status}:${test.phase}`)
      })
      const dto = context.services.speedtests.begin({
        machineId: machine.machineId,
        actor: 'admin',
      })
      expect(
        context.services.speedtests.ingest(
          machine.machineId,
          progress(dto.id, { phase: 'latency', currentMbps: null, progress: 0.2 }),
        ),
      ).toBe(true)
      const download = progress(dto.id)
      context.services.speedtests.ingest(machine.machineId, download)
      const upload = progress(dto.id, {
        phase: 'upload',
        currentMbps: 40,
        uploadMbps: 40,
        progress: 0.8,
        bytes: 2_000_000,
      })
      context.services.speedtests.ingest(machine.machineId, upload)
      const live = context.services.speedtests.get(dto.id)
      expect(live.status).toBe('running')
      expect(live.phase).toBe('upload')
      expect(live.points).toHaveLength(2)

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
        }),
      )
      const finished = context.services.speedtests.get(dto.id)
      expect(finished.status).toBe('completed')
      expect(finished.live).toBe(false)
      expect(finished.downloadMbps).toBe(118.4)
      expect(finished.uploadMbps).toBe(39.2)
      expect(finished.latencyMs).toBe(17.5)
      expect(finished.points).toHaveLength(2)
      expect(finished.provider).toBe('scaleway-vitry')
      expect(finished.targetHost).toBe('ping.online.net')
      expect(finished.targetPort).toBe(5200)
      expect(finished.durationSeconds).toBe(10)
      expect(finished.mode).toBe('iperf3')

      const row = context.services.db
        .select()
        .from(speedTests)
        .where(eq(speedTests.id, dto.id))
        .get()
      expect(row?.status).toBe('completed')
      expect(row?.samples).toHaveLength(2)
      expect(row?.finishedAt).not.toBeNull()
      expect(row?.provider).toBe('scaleway-vitry')
      expect(context.services.speedtests.recent(machine.machineId)).toHaveLength(1)
      expect(events.at(-1)).toBe('completed:complete')
    } finally {
      context.close()
    }
  })

  test('maps command failure, cancellation and stale deadlines to terminal states', async () => {
    const context = createTestContext()
    try {
      const machine = enrollMachine(context)
      online(context, machine.machineId)

      const failed = context.services.speedtests.begin({
        machineId: machine.machineId,
        actor: 'admin',
      })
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

      const expired = context.services.speedtests.begin({
        machineId: machine.machineId,
        actor: 'admin',
      })
      context.services.db
        .update(speedTests)
        .set({ expiresAt: Date.now() - 1_000 })
        .where(eq(speedTests.id, expired.id))
        .run()
      expect(context.services.speedtests.expireStale()).toBe(1)
      expect(context.services.speedtests.get(expired.id).status).toBe('timed_out')

      const cancelled = context.services.speedtests.begin({
        machineId: machine.machineId,
        actor: 'admin',
      })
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
      expect(context.services.speedtests.get(cancelled.id).status).toBe('cancelled')
    } finally {
      context.close()
    }
  })

  test('ticket-gated transfer endpoints are bounded and expire with the test', async () => {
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
      expect(dto.provider).toBe('monitoring-server')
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
        {
          method: 'POST',
        },
      )
      expect(missing.status).toBe(404)

      const first = await admin.request(path, { method: 'POST' })
      expect(first.status).toBe(202)
      const created = (await first.json()) as { id: string }
      expect(created.id).toBeString()

      const second = await admin.request(path, { method: 'POST' })
      expect(second.status).toBe(409)
      const third = await admin.request(path, { method: 'POST' })
      expect(third.status).toBe(409)
      const limited = await admin.request(path, { method: 'POST' })
      expect(limited.status).toBe(429)
      expect(limited.headers.get('retry-after')).toBeString()

      const list = await appFor(context, 'viewer').request(path)
      expect(list.status).toBe(200)
      expect(((await list.json()) as unknown[]).length).toBe(1)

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

  test('validates provider, port, duration and custom target metadata', async () => {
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
          body: JSON.stringify(body),
        })

      const invalidPort = await post({ provider: 'scaleway-vitry', port: 6000 })
      expect(invalidPort.status).toBe(422)
      expect(((await invalidPort.json()) as { error: { code: string } }).error.code).toBe(
        'invalid_port',
      )

      const invalidDuration = await post({ durationSeconds: 2 })
      expect(invalidDuration.status).toBe(400)

      const valid = await post({
        provider: 'milkywan-croissy',
        port: 9210,
        durationSeconds: 12,
      })
      expect(valid.status).toBe(202)
      const created = (await valid.json()) as {
        provider: string
        targetHost: string
        targetPort: number
        durationSeconds: number
        mode: string
        targetKind: string
      }
      expect(created.provider).toBe('milkywan-croissy')
      expect(created.targetHost).toBe('speedtest.milkywan.fr')
      expect(created.targetPort).toBe(9210)
      expect(created.durationSeconds).toBe(12)
      expect(created.mode).toBe('iperf3')
      expect(created.targetKind).toBe('external-iperf3')
    } finally {
      context.close()
    }
  })
})
