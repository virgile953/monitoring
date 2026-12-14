import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createApp } from '../apps/server/src/app.ts'
import type { Auth } from '../apps/server/src/auth/config.ts'
import { createTestContext, type TestContext } from './helpers.ts'

type Role = 'admin' | 'viewer' | null

function fakeAuth(role: Role, sessionAgeMs = 0, twoFactorEnabled = true): Auth {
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
                twoFactorEnabled,
              },
              session: {
                id: `session-${role}`,
                userId: `user-${role}`,
                createdAt: new Date(Date.now() - sessionAgeMs),
                updatedAt: new Date(Date.now() - sessionAgeMs),
                expiresAt: new Date(Date.now() + 3_600_000),
                token: 'token',
              },
            }
          : null,
    },
    handler: async () => new Response(null, { status: 404 }),
  } as unknown as Auth
}

interface Actor {
  role: Role
  ageMs?: number
}

describe('HTTP route authorization matrix', () => {
  let context: TestContext
  beforeEach(() => {
    context = createTestContext()
  })
  afterEach(() => {
    context.close()
  })

  function app(actor: Actor) {
    return createApp({
      config: { ...context.services.config, dashboardPublic: true },
      services: context.services,
      auth: fakeAuth(actor.role, actor.ageMs),
      logger: context.services.logger,
    })
  }

  async function call(
    actor: Actor,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: { error?: { code?: string } } }> {
    const response = await app(actor).request(path, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: response.status, body: (await response.json().catch(() => ({}))) as never }
  }

  test('health and readiness stay public', async () => {
    expect((await call({ role: null }, 'GET', '/api/v1/health')).status).toBe(200)
    expect((await call({ role: null }, 'GET', '/api/v1/ready')).status).toBe(200)
  })

  test('protected reads reject anonymous callers', async () => {
    for (const path of ['/api/v1/settings', '/api/v1/machines', '/api/v1/overview']) {
      const result = await call({ role: null }, 'GET', path)
      expect(result.status).toBe(401)
      expect(result.body.error?.code).toBe('unauthorized')
    }
  })

  test('viewers can read operational data but not administrator data', async () => {
    const viewer = { role: 'viewer' as const }
    for (const path of [
      '/api/v1/settings',
      '/api/v1/machines',
      '/api/v1/overview',
      '/api/v1/backups',
      '/api/v1/agent-releases',
      '/api/v1/notifications',
      '/api/v1/incidents',
      '/api/v1/monitors',
    ]) {
      expect((await call(viewer, 'GET', path)).status).toBe(200)
    }
    for (const path of [
      '/api/v1/audit',
      '/api/v1/enrollment-tokens',
      '/api/v1/provisioning/options',
      '/api/v1/provisioning/jobs',
    ]) {
      const result = await call(viewer, 'GET', path)
      expect(result.status).toBe(403)
      expect(result.body.error?.code).toBe('forbidden')
    }
  })

  test('viewers cannot mutate machines, settings or sensitive operations', async () => {
    const viewer = { role: 'viewer' as const }
    const attempts: Array<[string, string, unknown]> = [
      ['PATCH', '/api/v1/settings/general', { publicUrl: 'https://example.com' }],
      ['PATCH', '/api/v1/machines/00000000-0000-0000-0000-000000000000', { name: 'x' }],
      ['POST', '/api/v1/machines/00000000-0000-0000-0000-000000000000/actions', {}],
      ['DELETE', '/api/v1/machines/00000000-0000-0000-0000-000000000000', undefined],
      ['POST', '/api/v1/backups', undefined],
      ['POST', '/api/v1/enrollment-tokens', { label: 'x', ttlSeconds: 60, autoApprove: false }],
    ]
    for (const [method, path, body] of attempts) {
      expect((await call(viewer, method, path, body)).status).toBe(403)
    }
  })

  test('administrators reach administrator endpoints', async () => {
    const admin = { role: 'admin' as const }
    for (const path of [
      '/api/v1/audit',
      '/api/v1/enrollment-tokens',
      '/api/v1/provisioning/options',
      '/api/v1/provisioning/jobs',
    ]) {
      expect((await call(admin, 'GET', path)).status).toBe(200)
    }
  })

  test('fresh sessions are required for destructive operations', async () => {
    const stale = { role: 'admin' as const, ageMs: 25 * 60 * 60 * 1000 }
    const attempts: Array<[string, string, unknown]> = [
      ['POST', '/api/v1/machines/00000000-0000-0000-0000-000000000000/actions', {}],
      ['DELETE', '/api/v1/machines/00000000-0000-0000-0000-000000000000', undefined],
      ['POST', '/api/v1/backups', undefined],
      ['POST', '/api/v1/provisioning/jobs', {}],
      ['POST', '/api/v1/rollouts/00000000-0000-0000-0000-000000000000/cancel', undefined],
    ]
    for (const [method, path, body] of attempts) {
      const result = await call(stale, method, path, body)
      expect(result.status).toBe(403)
      expect(result.body.error?.code).toBe('reauth_required')
    }
  })

  test('fresh administrators pass the session gate and fail later validation', async () => {
    const admin = { role: 'admin' as const }
    const emptyAction = await call(
      admin,
      'POST',
      '/api/v1/machines/00000000-0000-0000-0000-000000000000/actions',
      {},
    )
    expect(emptyAction.status).toBe(400)
    expect(emptyAction.body.error?.code).toBe('validation_error')

    const invalidUrl = await call(admin, 'PATCH', '/api/v1/settings/general', {
      publicUrl: 'not-a-url',
    })
    expect(invalidUrl.status).toBe(400)
    expect(invalidUrl.body.error?.code).toBe('validation_error')

    const missing = await call(
      admin,
      'PATCH',
      '/api/v1/machines/00000000-0000-0000-0000-000000000000',
      { name: 'renamed' },
    )
    expect(missing.status).toBe(404)
  })

  test('unknown settings sections return not found', async () => {
    const result = await call({ role: 'admin' }, 'PATCH', '/api/v1/settings/nope', {})
    expect(result.status).toBe(404)
    expect(result.body.error?.code).toBe('not_found')
  })
})

describe('two-factor requirement for administrators', () => {
  let context: TestContext
  beforeEach(() => {
    context = createTestContext()
  })
  afterEach(() => {
    context.close()
  })

  function app(actor: { role: Role; twoFactorEnabled?: boolean }) {
    return createApp({
      config: { ...context.services.config, dashboardPublic: true },
      services: context.services,
      auth: fakeAuth(actor.role, 0, actor.twoFactorEnabled ?? false),
      logger: context.services.logger,
    })
  }

  async function setRequirement(enabled: boolean) {
    const response = await app({ role: 'admin', twoFactorEnabled: true }).request(
      '/api/v1/settings/authentication',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          twoFactorRequiredForAdmins: enabled,
          sessionExpiryDays: 7,
        }),
      },
    )
    expect(response.status).toBe(200)
  }

  test('blocks admin actions until an admin enrolls two-factor authentication', async () => {
    await setRequirement(true)
    const blocked = await app({ role: 'admin', twoFactorEnabled: false }).request('/api/v1/audit')
    expect(blocked.status).toBe(403)
    const body = (await blocked.json()) as { error?: { code?: string; message?: string } }
    expect(body.error?.code).toBe('two_factor_required')
    expect(body.error?.message).toContain('Two-factor authentication')

    const enrolled = await app({ role: 'admin', twoFactorEnabled: true }).request('/api/v1/audit')
    expect(enrolled.status).toBe(200)

    const viewer = await app({ role: 'viewer' }).request('/api/v1/machines')
    expect(viewer.status).toBe(200)

    const me = await app({ role: 'admin', twoFactorEnabled: false }).request('/api/v1/auth/me')
    expect(me.status).toBe(200)
  })

  test('does not require two-factor authentication by default', async () => {
    const response = await app({ role: 'admin', twoFactorEnabled: false }).request('/api/v1/audit')
    expect(response.status).toBe(200)
  })
})
