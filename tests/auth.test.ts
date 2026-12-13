import { describe, expect, test } from 'bun:test'
import {
  FRESH_SESSION_MAX_AGE_MS,
  requireFreshSession,
} from '../apps/server/src/auth/middleware.ts'
import type { SessionData } from '../apps/server/src/auth/types.ts'

function sessionWithAge(ageMs: number): SessionData {
  const now = Date.now()
  return {
    user: {
      id: 'user-1',
      name: 'Administrator',
      email: 'admin@example.com',
      role: 'admin',
    },
    session: {
      id: 'session-1',
      userId: 'user-1',
      createdAt: new Date(now - ageMs),
      updatedAt: new Date(now - ageMs),
      expiresAt: new Date(now + 86_400_000),
      token: 'test-token',
    },
  } as unknown as SessionData
}

const middleware = requireFreshSession()

async function run(session: SessionData | null) {
  let nextCalled = false
  const context = {
    get: (key: string) => (key === 'session' ? session : undefined),
    json: (body: unknown, status: number) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
  } as unknown as Parameters<typeof middleware>[0]
  const response = await middleware(context, async () => {
    nextCalled = true
  })
  return { response, nextCalled }
}

describe('requireFreshSession', () => {
  test('rejects an unauthenticated request', async () => {
    const { response, nextCalled } = await run(null)
    expect(nextCalled).toBe(false)
    expect(response?.status).toBe(401)
  })

  test('accepts a session younger than 24 hours', async () => {
    const { response, nextCalled } = await run(sessionWithAge(23 * 60 * 60 * 1000))
    expect(nextCalled).toBe(true)
    expect(response).toBeUndefined()
  })

  test('rejects a session exactly 24 hours old', async () => {
    const { response, nextCalled } = await run(sessionWithAge(FRESH_SESSION_MAX_AGE_MS))
    expect(nextCalled).toBe(false)
    expect(response?.status).toBe(403)
    const body = (await response?.json()) as { error?: { code?: string; message?: string } }
    expect(body.error?.code).toBe('reauth_required')
    expect(body.error?.message).toContain('24 hours')
  })

  test('rejects an older session', async () => {
    const { response, nextCalled } = await run(sessionWithAge(FRESH_SESSION_MAX_AGE_MS + 60_000))
    expect(nextCalled).toBe(false)
    expect(response?.status).toBe(403)
  })
})
