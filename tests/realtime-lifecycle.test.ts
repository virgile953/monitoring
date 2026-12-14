import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import type { Logger } from '../apps/server/src/logger.ts'
import { AgentSessionStore } from '../apps/server/src/realtime/agent-sessions.ts'
import { recordAnnouncedInterfaces } from '../apps/server/src/realtime/announced-interfaces.ts'
import { announcementRejection } from '../apps/server/src/realtime/announcement-policy.ts'
import { consumeRateLimit, parseJsonFrame } from '../apps/server/src/realtime/rate-limit.ts'
import { safeSend } from '../apps/server/src/realtime/send.ts'
import type { SocketData } from '../apps/server/src/realtime/types.ts'
import { RealtimeHub } from '../apps/server/src/realtime.ts'
import {
  agentSessions,
  session as authSession,
  user as authUser,
  machines,
  networkInterfaces,
} from '../packages/database/src/index.ts'
import { createTestContext, enrollMachine, snapshot, type TestContext } from './helpers.ts'

type FakeSocket = {
  data: SocketData
  sent: unknown[]
  closes: Array<{ code?: number; reason?: string }>
  buffered: number
  failSend: boolean
  send: (text: string) => void
  close: (code?: number, reason?: string) => void
  getBufferedAmount: () => number
}

function fakeAgent(machineId: string): FakeSocket {
  return fakeSocket({
    kind: 'agent',
    machineId,
    credentialId: 'credential-1',
    connectedAt: 0,
    announced: false,
    capabilities: [],
    bootId: null,
    sessionId: null,
    lastSeq: 0,
    windowStart: 0,
    windowCount: 0,
    lastPersistedAt: 0,
    shutdown: false,
  })
}

function fakeDashboard(sessionId = 'session-1', role = 'admin', userId = 'user-1'): FakeSocket {
  return fakeSocket({
    kind: 'dashboard',
    userId,
    sessionId,
    role,
    subscriptions: null,
    connectedAt: 0,
    windowStart: 0,
    windowCount: 0,
  })
}

function fakeSocket(data: SocketData): FakeSocket {
  const socket: FakeSocket = {
    data,
    sent: [],
    closes: [],
    buffered: 0,
    failSend: false,
    send(text) {
      if (socket.failSend) throw new Error('socket failed')
      socket.sent.push(JSON.parse(text))
    },
    close(code, reason) {
      socket.closes.push({ code, reason })
    },
    getBufferedAmount() {
      return socket.buffered
    },
  }
  return socket
}

function captureLogger(): { logger: Logger; warnings: string[] } {
  const warnings: string[] = []
  const logger: Logger = {
    debug() {},
    info() {},
    warn(message) {
      warnings.push(message)
    },
    error() {},
    child() {
      return logger
    },
  }
  return { logger, warnings }
}

function createHub(context: TestContext) {
  return new RealtimeHub(
    context.services.db,
    context.services.machines,
    context.services.agentConfiguration,
    context.services.telemetry,
    context.services.incidents,
    context.services.provisioning,
    context.services.commands,
    context.services.latency,
    context.services.speedtests,
    context.services.bus,
    context.services.logger,
  )
}

function seedDashboardSession(
  context: TestContext,
  options: {
    userId?: string
    sessionId?: string
    role?: string
    expiresAt?: Date
    banned?: boolean
  } = {},
): { userId: string; sessionId: string } {
  const userId = options.userId ?? 'user-1'
  const sessionId = options.sessionId ?? 'session-1'
  const now = new Date()
  const existing = context.runtime.db.select().from(authUser).where(eq(authUser.id, userId)).get()
  if (!existing) {
    context.runtime.db
      .insert(authUser)
      .values({
        id: userId,
        name: userId,
        email: `${userId}@example.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
        role: options.role ?? 'admin',
        twoFactorEnabled: false,
        banned: options.banned ?? false,
      })
      .run()
  }
  context.runtime.db
    .insert(authSession)
    .values({
      id: sessionId,
      expiresAt: options.expiresAt ?? new Date(now.getTime() + 3_600_000),
      token: `token-${sessionId}`,
      userId,
      createdAt: now,
      updatedAt: now,
    })
    .run()
  return { userId, sessionId }
}

function asWs(socket: FakeSocket): Bun.ServerWebSocket<SocketData> {
  return socket as unknown as Bun.ServerWebSocket<SocketData>
}

function sentTypes(socket: FakeSocket): string[] {
  return socket.sent.map((message) => (message as { type: string }).type)
}

describe('realtime rate limiting and frame parsing', () => {
  test('resets the window only after the configured width', () => {
    const window = { windowStart: 1_000, windowCount: 0 }
    for (let index = 0; index < 400; index += 1) {
      expect(consumeRateLimit(window, 1_000, 400)).toBe(true)
    }
    expect(consumeRateLimit(window, 1_001, 400)).toBe(false)
    expect(consumeRateLimit(window, 11_001, 400)).toBe(true)
    expect(window.windowCount).toBe(1)
    expect(consumeRateLimit({ windowStart: 0, windowCount: 0 }, 5, 100)).toBe(true)
  })

  test('distinguishes invalid JSON from a JSON null value', () => {
    expect(parseJsonFrame('{')).toEqual({ ok: false })
    expect(parseJsonFrame('null')).toEqual({ ok: true, value: null })
    expect(parseJsonFrame(Buffer.from('{"type":"ping"}'))).toEqual({
      ok: true,
      value: { type: 'ping' },
    })
  })
})

describe('safe websocket send', () => {
  test('serializes messages and bounds slow clients', () => {
    const { logger, warnings } = captureLogger()
    const socket = fakeSocket({
      kind: 'dashboard',
      userId: 'u',
      sessionId: 's',
      role: 'admin',
      subscriptions: null,
      connectedAt: 0,
      windowStart: 0,
      windowCount: 0,
    })
    safeSend(socket, { type: 'hello' }, logger)
    expect(socket.sent).toEqual([{ type: 'hello' }])

    socket.buffered = 1_500_001
    safeSend(socket, { type: 'snapshot' }, logger)
    expect(socket.sent).toHaveLength(1)
    expect(socket.closes).toEqual([{ code: 1013, reason: 'client too slow' }])

    socket.failSend = true
    socket.buffered = 0
    safeSend(socket, { type: 'snapshot' }, logger)
    expect(warnings).toContain('websocket.send.failed')
    expect(socket.closes.at(-1)).toEqual({ code: 1011, reason: 'send failed' })
  })
})

describe('announcement policy', () => {
  test('only admits approved monitored machines', () => {
    expect(announcementRejection({ status: 'online', monitoringEnabled: true })).toBeNull()
    expect(announcementRejection({ status: 'pending', monitoringEnabled: true })).toMatchObject({
      message: 'Machine is awaiting administrator approval',
      closeCode: 4003,
    })
    expect(announcementRejection({ status: 'disabled', monitoringEnabled: true })).toMatchObject({
      message: 'Machine monitoring is disabled',
    })
    expect(announcementRejection({ status: 'online', monitoringEnabled: false })).toMatchObject({
      message: 'Machine monitoring is disabled',
    })
  })
})

describe('agent session persistence', () => {
  test('replaces open sessions, touches heartbeats and preserves terminal state', () => {
    const context = createTestContext()
    try {
      const machine = enrollMachine(context)
      const store = new AgentSessionStore(context.services.db)
      const base = {
        bootId: 'boot-1',
        agentVersion: '1.0.0',
        protocolVersion: 1,
        startedAt: 1,
      }
      store.announce(machine.machineId, { ...base, sessionId: 'session-1', sequence: 5 }, 100)
      store.touch('session-1', 9, 200)
      expect(
        context.services.db
          .select()
          .from(agentSessions)
          .where(eq(agentSessions.sessionId, 'session-1'))
          .get(),
      ).toMatchObject({ lastSeenAt: 200, lastSequence: 9, endedAt: null })

      store.endReplaced(machine.machineId, 'session-1', 300)
      store.announce(
        machine.machineId,
        { ...base, bootId: 'boot-2', sessionId: 'session-2', sequence: 1 },
        400,
      )
      // A second cleanup for the already-ended session must not touch the new one.
      store.endReplaced(machine.machineId, 'session-1', 500)
      expect(
        context.services.db
          .select()
          .from(agentSessions)
          .where(eq(agentSessions.sessionId, 'session-2'))
          .get(),
      ).toMatchObject({ endedAt: null })

      store.end('session-2', 'shutdown', 600)
      store.end('session-2', 'shutdown-again', 700)
      expect(
        context.services.db
          .select()
          .from(agentSessions)
          .where(eq(agentSessions.sessionId, 'session-2'))
          .get(),
      ).toMatchObject({ endedAt: 600, endReason: 'shutdown' })
    } finally {
      context.close()
    }
  })
})

describe('announced interface recording', () => {
  test('updates machine addresses and deduplicates interface rows', () => {
    const context = createTestContext()
    try {
      const machine = enrollMachine(context)
      let changes = 0
      const unsubscribe = context.services.bus.on('machine.changed', () => {
        changes += 1
      })
      const interfaces = [
        {
          name: 'eth0',
          classification: 'ethernet',
          addresses: ['192.168.1.5/24', 'fe80::1/64', '127.0.0.1/8'],
          speedMbps: 1000,
          linkUp: true,
        },
        {
          name: 'tailscale0',
          classification: 'tailscale',
          addresses: ['100.64.0.2/32'],
          speedMbps: null,
          linkUp: true,
        },
        {
          name: 'docker0',
          classification: 'docker',
          addresses: ['172.17.0.1/16'],
          speedMbps: null,
          linkUp: false,
        },
      ]
      recordAnnouncedInterfaces(
        context.services.db,
        context.services.bus,
        machine.machineId,
        interfaces,
        { dnsName: 'host.tailnet.ts.net' },
        1_000,
      )
      unsubscribe()

      const rows = context.services.db
        .select()
        .from(networkInterfaces)
        .where(eq(networkInterfaces.machineId, machine.machineId))
        .all()
      expect(rows).toHaveLength(3)
      const machineRow = context.services.db
        .select()
        .from(machines)
        .where(eq(machines.id, machine.machineId))
        .get()
      expect(machineRow?.ipAddresses).toEqual(['192.168.1.5', '100.64.0.2'])
      expect(machineRow?.tailscaleDnsName).toBe('host.tailnet.ts.net')
      expect(changes).toBe(1)

      recordAnnouncedInterfaces(
        context.services.db,
        context.services.bus,
        machine.machineId,
        [
          {
            name: 'eth0',
            classification: 'ethernet',
            addresses: ['192.168.1.6/24'],
            speedMbps: 2500,
            linkUp: true,
          },
        ],
        null,
        2_000,
      )
      const updated = context.services.db
        .select()
        .from(networkInterfaces)
        .where(eq(networkInterfaces.machineId, machine.machineId))
        .all()
      expect(updated).toHaveLength(3)
      expect(updated.find((row) => row.name === 'eth0')).toMatchObject({
        speedMbps: 2500,
        lastSeenAt: 2_000,
      })
      expect(
        context.services.db.select().from(machines).where(eq(machines.id, machine.machineId)).get()
          ?.ipAddresses,
      ).toEqual(['192.168.1.6'])
    } finally {
      context.close()
    }
  })
})

describe('realtime connection lifecycle', () => {
  test('replacing an agent socket does not let the old socket remove the new one', () => {
    const context = createTestContext()
    const hub = createHub(context)
    try {
      const machine = enrollMachine(context)
      const handlers = hub.handlers()
      const oldSocket = fakeAgent(machine.machineId)
      const newSocket = fakeAgent(machine.machineId)
      handlers.open(asWs(oldSocket))
      handlers.open(asWs(newSocket))

      expect(oldSocket.closes).toContainEqual({ code: 4001, reason: 'replaced' })
      expect(sentTypes(oldSocket)).toContain('error')
      expect(hub.sendToAgent(machine.machineId, { type: 'ack', ackSeq: 1, serverTime: 1 })).toBe(
        true,
      )
      expect(sentTypes(newSocket)).toContain('ack')

      handlers.close(asWs(oldSocket), 1006, 'old closed')
      expect(hub.sendToAgent(machine.machineId, { type: 'ack', ackSeq: 2, serverTime: 2 })).toBe(
        true,
      )
      handlers.close(asWs(newSocket), 1000, 'new closed')
      handlers.close(asWs(newSocket), 1000, 'duplicate close')
      expect(hub.sendToAgent(machine.machineId, { type: 'ack', ackSeq: 3, serverTime: 3 })).toBe(
        false,
      )
    } finally {
      hub.stop()
      context.close()
    }
  })

  test('dashboard subscriptions filter telemetry and are removed deterministically', () => {
    const context = createTestContext()
    const hub = createHub(context)
    try {
      seedDashboardSession(context)
      const machine = enrollMachine(context)
      const handlers = hub.handlers()
      const subscribed = fakeDashboard()
      const other = fakeDashboard()
      handlers.open(asWs(subscribed))
      handlers.open(asWs(other))
      subscribed.sent = []
      other.sent = []

      handlers.message(
        asWs(subscribed),
        JSON.stringify({ type: 'subscribe', machineIds: [machine.machineId] }),
      )
      handlers.message(asWs(other), JSON.stringify({ type: 'subscribe', machineIds: ['other'] }))

      context.services.bus.emit('telemetry.received', {
        machineId: machine.machineId,
        receivedAt: 1,
        observedAt: 1,
        netRxBps: 100,
        netTxBps: 50,
        snapshot: snapshot(),
      })
      expect(sentTypes(subscribed)).toEqual(['telemetry'])
      expect(sentTypes(other)).toEqual([])

      context.services.bus.emit('machine.removed', { machineId: machine.machineId })
      subscribed.sent = []
      context.services.bus.emit('telemetry.received', {
        machineId: machine.machineId,
        receivedAt: 2,
        observedAt: 2,
        netRxBps: 100,
        netTxBps: 50,
        snapshot: snapshot(),
      })
      expect(sentTypes(subscribed)).toEqual([])

      handlers.close(asWs(subscribed), 1000, 'closed')
      subscribed.sent = []
      context.services.bus.emit('telemetry.received', {
        machineId: 'other',
        receivedAt: 3,
        observedAt: 3,
        netRxBps: 1,
        netTxBps: 1,
        snapshot: snapshot(),
      })
      expect(sentTypes(subscribed)).toEqual([])
    } finally {
      hub.stop()
      context.close()
    }
  })

  test('slow and failing dashboard clients are closed without blocking shutdown', () => {
    const context = createTestContext()
    const hub = createHub(context)
    try {
      const handlers = hub.handlers()
      const slow = fakeDashboard()
      slow.buffered = 2_000_000
      handlers.open(asWs(slow))
      expect(slow.closes.length).toBeGreaterThan(0)
      expect(slow.closes.every((entry) => entry.code === 1013)).toBe(true)
      expect(slow.sent).toEqual([])

      const failing = fakeDashboard()
      failing.failSend = true
      failing.buffered = 0
      handlers.open(asWs(failing))
      expect(failing.closes.length).toBeGreaterThan(0)
      expect(failing.closes.every((entry) => entry.code === 1011)).toBe(true)

      const healthy = fakeDashboard()
      handlers.open(asWs(healthy))
      hub.stop()
      expect(healthy.closes).toContainEqual({ code: 1001, reason: 'server shutting down' })
      expect(hub.sendToAgent('missing', { type: 'ack' })).toBe(false)
    } finally {
      context.close()
    }
  })

  test('explicit disconnects revoke the agent session exactly once', () => {
    const context = createTestContext()
    const hub = createHub(context)
    try {
      const machine = enrollMachine(context)
      const socket = fakeAgent(machine.machineId)
      hub.handlers().open(asWs(socket))
      hub.disconnectMachine(machine.machineId)
      expect(socket.closes).toContainEqual({ code: 4003, reason: 'revoked' })
      expect(sentTypes(socket)).toContain('revoked')
      expect(hub.sendToAgent(machine.machineId, { type: 'ack' })).toBe(false)
      hub.disconnectMachine(machine.machineId)
      expect(socket.closes.filter((entry) => entry.code === 4003)).toHaveLength(1)
    } finally {
      hub.stop()
      context.close()
    }
  })
})

describe('realtime session and credential revocation', () => {
  test('closes dashboard sockets after logout, role change, expiry, or ban', () => {
    const context = createTestContext()
    const hub = createHub(context)
    try {
      const seeded = seedDashboardSession(context)
      const handlers = hub.handlers()
      const socket = fakeDashboard(seeded.sessionId, 'admin', seeded.userId)
      handlers.open(asWs(socket))

      handlers.message(asWs(socket), JSON.stringify({ type: 'ping' }))
      expect(sentTypes(socket)).toContain('pong')

      context.runtime.db
        .update(authUser)
        .set({ role: 'viewer' })
        .where(eq(authUser.id, seeded.userId))
        .run()
      handlers.message(asWs(socket), JSON.stringify({ type: 'ping' }))
      expect(socket.closes).toContainEqual({ code: 4001, reason: 'session invalid' })

      context.runtime.db
        .update(authUser)
        .set({ role: 'admin' })
        .where(eq(authUser.id, seeded.userId))
        .run()
      const expiring = fakeDashboard(seeded.sessionId, 'admin', seeded.userId)
      handlers.open(asWs(expiring))
      hub.revalidateDashboardSessions(Date.now() + 10_000_000)
      expect(expiring.closes).toContainEqual({ code: 4001, reason: 'session invalid' })

      const second = seedDashboardSession(context, { sessionId: 'session-2' })
      const logoutSocket = fakeDashboard(second.sessionId, 'admin', second.userId)
      handlers.open(asWs(logoutSocket))
      context.services.bus.emit('auth.session.changed', {
        userId: second.userId,
        sessionId: second.sessionId,
      })
      expect(logoutSocket.closes).toContainEqual({ code: 4001, reason: 'session invalid' })

      const third = seedDashboardSession(context, { userId: 'user-3', sessionId: 'session-3' })
      const banned = fakeDashboard(third.sessionId, 'admin', third.userId)
      handlers.open(asWs(banned))
      context.runtime.db
        .update(authUser)
        .set({ banned: true, banReason: 'test' })
        .where(eq(authUser.id, third.userId))
        .run()
      hub.revalidateDashboardSessions()
      expect(banned.closes).toContainEqual({ code: 4001, reason: 'session invalid' })
    } finally {
      hub.stop()
      context.close()
    }
  })

  test('disconnects agents on credential revocation and machine removal', () => {
    const context = createTestContext()
    const hub = createHub(context)
    try {
      const machine = enrollMachine(context)
      const handlers = hub.handlers()
      const credentialRevoked = fakeAgent(machine.machineId)
      handlers.open(asWs(credentialRevoked))
      context.services.bus.emit('agent.credential.revoked', {
        machineId: machine.machineId,
      })
      expect(credentialRevoked.closes).toContainEqual({ code: 4003, reason: 'revoked' })
      expect(sentTypes(credentialRevoked)).toContain('revoked')

      const machineRemoved = fakeAgent(machine.machineId)
      handlers.open(asWs(machineRemoved))
      context.services.bus.emit('machine.removed', { machineId: machine.machineId })
      expect(machineRemoved.closes).toContainEqual({ code: 4003, reason: 'revoked' })
    } finally {
      hub.stop()
      context.close()
    }
  })

  test('credential rotation during recovery disconnects the previous agent socket', () => {
    const context = createTestContext()
    const hub = createHub(context)
    try {
      const machine = enrollMachine(context)
      const handlers = hub.handlers()
      const socket = fakeAgent(machine.machineId)
      handlers.open(asWs(socket))
      const recovery = context.services.enrollment.createToken({
        label: 'recovery',
        ttlSeconds: 600,
        autoApprove: true,
        machineId: machine.machineId,
        kind: 'recover',
        createdBy: null,
      })
      context.services.enrollment.enroll({
        token: recovery.token,
        machineId: machine.machineId,
        hostname: 'recovered',
        arch: 'x86_64',
        os: 'Ubuntu',
        osVersion: '24.04',
        kernel: '6.8.0',
        agentVersion: '0.6.0',
        protocolVersion: 1,
      })
      expect(socket.closes).toContainEqual({ code: 4003, reason: 'revoked' })
      expect(sentTypes(socket)).toContain('revoked')
      expect(hub.sendToAgent(machine.machineId, { type: 'ack' })).toBe(false)
    } finally {
      hub.stop()
      context.close()
    }
  })

  test('shutdown closes all sockets and stale identities receive no further events', () => {
    const context = createTestContext()
    const hub = createHub(context)
    try {
      const machine = enrollMachine(context)
      const seeded = seedDashboardSession(context)
      const handlers = hub.handlers()
      const dashboard = fakeDashboard(seeded.sessionId, 'admin', seeded.userId)
      const agent = fakeAgent(machine.machineId)
      handlers.open(asWs(dashboard))
      handlers.open(asWs(agent))
      const before = dashboard.sent.length

      context.runtime.db.delete(authSession).where(eq(authSession.id, seeded.sessionId)).run()
      handlers.message(asWs(dashboard), JSON.stringify({ type: 'ping' }))
      expect(dashboard.closes).toContainEqual({ code: 4001, reason: 'session invalid' })
      const afterClose = dashboard.sent.length
      context.services.bus.emit('machine.changed', { machineId: machine.machineId })
      expect(dashboard.sent.length).toBe(afterClose)
      expect(afterClose).toBe(before)

      const stillValid = seedDashboardSession(context, { userId: 'user-2', sessionId: 'session-2' })
      const activeDashboard = fakeDashboard(stillValid.sessionId, 'admin', stillValid.userId)
      handlers.open(asWs(activeDashboard))
      hub.stop()
      expect(activeDashboard.closes).toContainEqual({ code: 1001, reason: 'server shutting down' })
      expect(agent.closes).toContainEqual({ code: 1001, reason: 'server shutting down' })
      expect(dashboard.closes).toContainEqual({ code: 4001, reason: 'session invalid' })
      expect(hub.sendToAgent(machine.machineId, { type: 'ack' })).toBe(false)
      hub.stop()
    } finally {
      hub.stop()
      context.close()
    }
  })
})
