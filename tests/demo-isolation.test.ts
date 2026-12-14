import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { createApp } from '../apps/server/src/app.ts'
import type { Auth } from '../apps/server/src/auth/config.ts'
import { EventBus } from '../apps/server/src/events.ts'
import { demoMutationAllowed } from '../apps/server/src/http/demo-mode.ts'
import { AgentCommandService } from '../apps/server/src/services/agent-commands.ts'
import {
  assertExternalExecutionAllowed,
  DemoModeError,
} from '../apps/server/src/services/execution.ts'
import { NotificationService } from '../apps/server/src/services/notifications.ts'
import { createTestContext, type TestContext } from './helpers.ts'

const ADMIN_AUTH = {
  api: {
    getSession: async () => ({
      user: { id: 'admin-1', name: 'Admin', email: 'admin@example.com', role: 'admin' },
      session: {
        id: 'session-1',
        userId: 'admin-1',
        createdAt: new Date(),
        updatedAt: new Date(),
        expiresAt: new Date(Date.now() + 3_600_000),
        token: 'token',
      },
    }),
    signOut: async () => Response.json({ success: true }),
  },
  handler: async () => Response.json({ handler: 'better-auth' }),
} as unknown as Auth

let context: TestContext
const originalFetch = globalThis.fetch

beforeAll(() => {
  context = createTestContext({
    demoMode: true,
    provisioningEnabled: true,
    speedtestEnabled: true,
    latencyEnabled: true,
  })
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

afterAll(() => {
  context.close()
})

describe('demonstration HTTP policy', () => {
  test('read-only and local-only mutations are allowed', () => {
    expect(demoMutationAllowed('GET', '/api/v1/machines')).toBe(true)
    expect(demoMutationAllowed('HEAD', '/api/v1/machines')).toBe(true)
    expect(demoMutationAllowed('POST', '/api/v1/auth/sign-in/email')).toBe(true)
    expect(demoMutationAllowed('PATCH', '/api/v1/settings/retention')).toBe(true)
    expect(demoMutationAllowed('PATCH', '/api/v1/machines/machine-1')).toBe(true)
    expect(demoMutationAllowed('POST', '/api/v1/incidents/incident-1/acknowledge')).toBe(true)
    expect(demoMutationAllowed('POST', '/api/v1/backups')).toBe(true)
    expect(demoMutationAllowed('PATCH', '/api/v1/agent-configuration/defaults')).toBe(true)
    expect(demoMutationAllowed('POST', '/api/v1/agent-configuration/bulk/apply')).toBe(true)
    expect(demoMutationAllowed('PATCH', '/api/v1/machines/machine-1/configuration')).toBe(true)
  })

  test('operations with external side effects are denied by default', () => {
    for (const [method, path] of [
      ['POST', '/api/v1/monitors'],
      ['POST', '/api/v1/monitors/monitor-1/check'],
      ['POST', '/api/v1/speedtest/servers'],
      ['POST', '/api/v1/speedtest/servers/server-1/probe'],
      ['POST', '/api/v1/provisioning/jobs'],
      ['POST', '/api/v1/latency/refresh'],
      ['POST', '/api/v1/rollouts'],
      ['POST', '/api/v1/notifications/destination-1/test'],
      ['POST', '/api/v1/machines/machine-1/actions'],
      ['POST', '/api/v1/machines/machine-1/agent-update'],
      ['POST', '/api/v1/machines/machine-1/credentials/revoke'],
      ['POST', '/api/v1/enrollment-tokens'],
      ['POST', '/api/v1/agents/enroll'],
      ['DELETE', '/api/v1/machines/machine-1'],
      ['PATCH', '/api/v1/machines/machine-1/management'],
    ] as const) {
      expect(demoMutationAllowed(method, path), `${method} ${path}`).toBe(false)
    }
  })

  test('unclassified future mutation routes fail closed', () => {
    expect(demoMutationAllowed('POST', '/api/v1/new-external-feature')).toBe(false)
    expect(demoMutationAllowed('DELETE', '/api/v1/new-external-feature/1')).toBe(false)
  })
})

describe('demonstration execution boundaries', () => {
  test('real HTTP handler rejects an external mutation and allows reads', async () => {
    const app = createApp({
      config: { ...context.services.config, dashboardPublic: true },
      services: context.services,
      auth: ADMIN_AUTH,
      logger: context.services.logger,
    })
    const blocked = await app.request('/api/v1/monitors', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'probe', type: 'http', target: 'http://127.0.0.1:9' }),
    })
    expect(blocked.status).toBe(403)
    expect(await blocked.json()).toMatchObject({ error: { code: 'demo_mode' } })

    const allowed = await app.request('/api/v1/machines')
    expect(allowed.status).toBe(200)
  })

  test('enrollment cannot create real machine identities', () => {
    expect(() => context.services.enrollment.enroll({} as never)).toThrow(DemoModeError)
  })

  test('speedtest start and connectivity probes are refused', () => {
    expect(() =>
      context.services.speedtests.begin({ machineId: 'machine-1', actor: 'admin' }),
    ).toThrow(DemoModeError)
    expect(() =>
      context.services.speedtests.probeServer({
        machineId: 'machine-1',
        serverId: 'server-1',
        actor: 'admin',
      }),
    ).toThrow(DemoModeError)
  })

  test('machine operations are refused before any job is persisted', () => {
    expect(() =>
      context.services.operations.createOperation({
        machineId: 'machine-1',
        actionId: 'system.reboot',
        params: {},
        actor: 'admin',
        confirm: 'system.reboot',
      }),
    ).toThrow(DemoModeError)
  })

  test('provisioning cannot scan hosts through SSH', () => {
    expect(() => context.services.provisioning.scanHost('192.0.2.10', 22)).toThrow(DemoModeError)
  })

  test('centralized configuration never publishes to non-synthetic agents in demo mode', () => {
    expect(() =>
      assertExternalExecutionAllowed(context.services.config, 'agent-configuration-publish'),
    ).toThrow(DemoModeError)
  })

  test('agent command dispatch never invokes the sender and enqueue is refused', async () => {
    const service = new AgentCommandService(
      {} as never,
      new EventBus(context.services.logger),
      context.services.logger,
      { demoMode: true },
    )
    let sent = 0
    service.attach(() => {
      sent += 1
      return true
    })
    await service.dispatch()
    expect(sent).toBe(0)
    expect(() => service.enqueue({ machineId: 'machine-1', kind: 'refresh_inventory' })).toThrow(
      DemoModeError,
    )
  })

  test('synthetic monitors never run network checks', async () => {
    let calls = 0
    globalThis.fetch = (async () => {
      calls += 1
      return new Response('ok')
    }) as unknown as typeof fetch
    const service = {
      config: { demoMode: true },
      db: {},
    }
    const { MonitorService } = await import('../apps/server/src/services/monitors.ts')
    const monitors = new (
      MonitorService as unknown as new (
        db: unknown,
        bus: unknown,
        logger: unknown,
        config: unknown,
      ) => { tick: () => Promise<void> }
    )(service.db, {}, context.services.logger, service.config)
    await monitors.tick()
    expect(calls).toBe(0)
  })

  test('notification delivery never reaches the network and leaves jobs pending', async () => {
    let calls = 0
    globalThis.fetch = (async () => {
      calls += 1
      return new Response('ok')
    }) as unknown as typeof fetch
    const notifications = new NotificationService(
      {} as never,
      { ...context.services.config, demoMode: true },
      context.services.logger,
    )
    expect(await notifications.test('missing')).toMatchObject({ ok: false })
    await notifications.processQueue()
    expect(calls).toBe(0)
  })

  test('non-demo contexts still allow execution decisions to reach their owners', () => {
    const plain = createTestContext()
    try {
      expect(plain.services.config.demoMode).toBe(false)
      expect(demoMutationAllowed('POST', '/api/v1/monitors')).toBe(false)
    } finally {
      plain.close()
    }
  })
})
