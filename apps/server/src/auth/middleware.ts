import { createMiddleware } from 'hono/factory'
import type { Auth } from './config.ts'
import type { AppEnv, SessionData } from './types.ts'

export function authContext(auth: Auth) {
  return createMiddleware<AppEnv>(async (c, next) => {
    let session: SessionData | null = null
    try {
      session = await auth.api.getSession({ headers: c.req.raw.headers })
    } catch {
      session = null
    }
    c.set('session', session)
    await next()
  })
}

export function requireAuth() {
  return createMiddleware<AppEnv>(async (c, next) => {
    const session = c.get('session')
    if (!session) {
      return c.json({ error: { code: 'unauthorized', message: 'Authentication required' } }, 401)
    }
    return next()
  })
}

export function requireAdmin() {
  return createMiddleware<AppEnv>(async (c, next) => {
    const session = c.get('session')
    if (!session) {
      return c.json({ error: { code: 'unauthorized', message: 'Authentication required' } }, 401)
    }
    if (session.user.role !== 'admin') {
      return c.json({ error: { code: 'forbidden', message: 'Administrator role required' } }, 403)
    }
    return next()
  })
}

export const FRESH_SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000

export function requireFreshSession() {
  return createMiddleware<AppEnv>(async (c, next) => {
    const session = c.get('session')
    if (!session) {
      return c.json({ error: { code: 'unauthorized', message: 'Authentication required' } }, 401)
    }
    const createdAt = new Date(session.session.createdAt).getTime()
    if (Number.isFinite(createdAt) && Date.now() - createdAt >= FRESH_SESSION_MAX_AGE_MS) {
      return c.json(
        {
          error: {
            code: 'reauth_required',
            message: 'Sign in again: this operation requires a session younger than 24 hours',
          },
        },
        403,
      )
    }
    return next()
  })
}

export function currentUser(c: { get: (key: 'session') => SessionData | null }) {
  return c.get('session')?.user ?? null
}
