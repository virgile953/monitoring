import { createMiddleware } from 'hono/factory'
import {
  decisionToErrorBody,
  evaluateUserAccess,
  FRESH_SESSION_MAX_AGE_MS,
  type RouteRequirement,
} from '../security/permissions.ts'
import type { Auth } from './config.ts'
import type { AppEnv, SessionData } from './types.ts'

export { FRESH_SESSION_MAX_AGE_MS }

export function authContext(auth: Auth, twoFactorRequired: () => boolean = () => false) {
  return createMiddleware<AppEnv>(async (c, next) => {
    let session: SessionData | null = null
    try {
      session = await auth.api.getSession({ headers: c.req.raw.headers })
    } catch {
      session = null
    }
    c.set('session', session)
    c.set('twoFactorRequiredForAdmins', twoFactorRequired())
    await next()
  })
}

function requireAccess(requirement: RouteRequirement) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const session = c.get('session')
    const decision = evaluateUserAccess({
      role: session?.user.role,
      sessionCreatedAt: session?.session.createdAt,
      requirement,
      twoFactorRequired: c.get('twoFactorRequiredForAdmins') ?? false,
      twoFactorEnabled: session?.user.twoFactorEnabled ?? false,
    })
    if (!decision.allowed) {
      return c.json(decisionToErrorBody(decision), decision.status as 401 | 403)
    }
    return next()
  })
}

export function requireAuth() {
  return requireAccess('authenticated')
}

export function requireAdmin() {
  return requireAccess('admin')
}

export function requireFreshSession() {
  return requireAccess('admin-fresh')
}

export function currentUser(c: { get: (key: 'session') => SessionData | null }) {
  return c.get('session')?.user ?? null
}
