import type { Hono } from 'hono'
import { z } from 'zod'
import { requireAdmin } from '../../auth/middleware.ts'
import type { AppEnv } from '../../auth/types.ts'
import { ApiError } from '../../http/errors.ts'
import { actorOf } from '../../http/identity.ts'
import type { AppDependencies } from '../../http/types.ts'
import { parseBody } from '../../http/validation.ts'

const monitorSchema = z.object({
  name: z.string().trim().min(1).max(60),
  type: z.enum(['http', 'https', 'tcp', 'dns', 'tls']),
  target: z.string().trim().min(1).max(2048),
  machineId: z.string().nullable().optional(),
  intervalSeconds: z.number().int().min(10).max(3600).optional(),
  timeoutMs: z.number().int().min(1000).max(30_000).optional(),
  expectedStatus: z.number().int().min(100).max(599).nullable().optional(),
  expectedResult: z.string().max(512).nullable().optional(),
  failureThreshold: z.number().int().min(1).max(20).optional(),
  recoveryThreshold: z.number().int().min(1).max(20).optional(),
  maintenance: z.boolean().optional(),
  enabled: z.boolean().optional(),
  authorizedPrivate: z.boolean().optional(),
})

export function registerMonitorRoutes(app: Hono<AppEnv>, deps: AppDependencies): void {
  const { services } = deps

  app.get('/api/v1/monitors', (c) => c.json(services.monitors.list()))

  app.post('/api/v1/monitors', requireAdmin(), async (c) => {
    const body = parseBody(monitorSchema, await c.req.json())
    const monitor = await services.monitors.create(body)
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'monitor.created',
      { type: 'monitor', id: monitor.id },
      { type: monitor.type, target: monitor.target },
    )
    return c.json(monitor)
  })

  app.patch('/api/v1/monitors/:id', requireAdmin(), async (c) => {
    const body = parseBody(monitorSchema.partial(), await c.req.json())
    const monitor = services.monitors.update(c.req.param('id'), body)
    if (!monitor) throw new ApiError(404, 'not_found', 'Monitor not found')
    return c.json(monitor)
  })

  app.delete('/api/v1/monitors/:id', requireAdmin(), (c) => {
    services.monitors.remove(c.req.param('id'))
    return c.json({ removed: true })
  })

  app.get('/api/v1/monitors/:id/checks', (c) =>
    c.json(
      services.monitors.checks(
        c.req.param('id'),
        Math.min(Number(c.req.query('limit') ?? 100), 500),
      ),
    ),
  )

  app.post('/api/v1/monitors/:id/check', requireAdmin(), async (c) => {
    const check = await services.monitors.checkNow(c.req.param('id'))
    if (!check) throw new ApiError(404, 'not_found', 'Monitor not found')
    return c.json(check)
  })
}
