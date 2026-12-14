import type { MiddlewareHandler } from 'hono'
import type { AppEnv } from '../auth/types.ts'
import type { AppConfig } from '../config.ts'
import { ApiError } from './errors.ts'

/**
 * Demonstration installations run with synthetic machines and must not be able
 * to reach real infrastructure. Read-only exploration stays available; any
 * action that would queue a remote command, probe a public endpoint, send a
 * notification or provision a host is refused server-side.
 */
export function demoModeGuard(config: AppConfig): MiddlewareHandler<AppEnv> {
  if (!config.demoMode) return async (_c, next) => next()
  return async (c, next) => {
    const method = c.req.method
    const path = c.req.path
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next()
    if (isBlockedDemoMutation(path)) {
      throw new ApiError(
        403,
        'demo_mode',
        'This action is disabled in demonstration mode because it could contact real infrastructure.',
      )
    }
    return next()
  }
}

function isBlockedDemoMutation(path: string): boolean {
  if (path.startsWith('/api/v1/provisioning')) return true
  if (path.startsWith('/api/v1/speedtest')) return true
  if (path.startsWith('/api/v1/monitors')) return true
  if (path.startsWith('/api/v1/notifications')) return true
  if (path.startsWith('/api/v1/rollouts')) return true
  if (path === '/api/v1/latency/refresh') return true
  return /^\/api\/v1\/machines\/[^/]+\/(actions|agent-update|speedtests|wol)$/.test(path)
}
