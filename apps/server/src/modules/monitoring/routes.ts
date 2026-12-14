import type { Hono } from 'hono'
import { z } from 'zod'
import { requireAdmin } from '../../auth/middleware.ts'
import type { AppEnv } from '../../auth/types.ts'
import { ApiError } from '../../http/errors.ts'
import { actorOf } from '../../http/identity.ts'
import type { AppDependencies } from '../../http/types.ts'
import { parseBody } from '../../http/validation.ts'
import {
  containerInventory,
  eventFeed,
  monitoredInterfaces,
  serviceInventory,
  updateService,
} from '../../services/monitoring-views.ts'

export function registerMonitoringRoutes(app: Hono<AppEnv>, deps: AppDependencies): void {
  const { services } = deps

  app.get('/api/v1/overview', (c) => c.json(services.analytics.overview()))

  app.get('/api/v1/network', (c) => {
    const from = Number(c.req.query('from') ?? Date.now() - 30 * 86_400_000)
    const to = Number(c.req.query('to') ?? Date.now())
    const machineId = c.req.query('machineId') ?? undefined
    return c.json({
      usage: services.analytics.networkUsage({ machineId, from, to, hourly: true }),
      quotas: services.quotas.list(),
      interfaces: monitoredInterfaces(services.db),
    })
  })

  app.get('/api/v1/services', (c) => c.json(serviceInventory(services.db, services.machines)))

  app.patch('/api/v1/services/:machineId/:name', requireAdmin(), async (c) => {
    const machineId = c.req.param('machineId')
    const name = decodeURIComponent(c.req.param('name'))
    const body = parseBody(
      z.object({ monitored: z.boolean().optional(), ignored: z.boolean().optional() }),
      await c.req.json(),
    )
    if (!updateService(services.db, services.bus, machineId, name, body)) {
      throw new ApiError(404, 'not_found', 'Service not found')
    }
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'service.updated',
      { type: 'service', id: name },
      { machineId, ...body },
    )
    return c.json({ updated: true })
  })

  app.get('/api/v1/containers', (c) => c.json(containerInventory(services.db, services.machines)))

  app.get('/api/v1/events', (c) => {
    const limit = Math.min(Number(c.req.query('limit') ?? 100), 500)
    return c.json(
      eventFeed(services.db, services.machines, {
        limit,
        machineId: c.req.query('machineId') ?? undefined,
      }),
    )
  })
}
