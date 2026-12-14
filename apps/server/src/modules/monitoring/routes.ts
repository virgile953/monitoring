import {
  availabilityEvents,
  containers,
  machines,
  networkInterfaces,
  services as servicesTable,
} from '@monitoring/database'
import { and, asc, desc, eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { z } from 'zod'
import { requireAdmin } from '../../auth/middleware.ts'
import type { AppEnv } from '../../auth/types.ts'
import { changesOf } from '../../db-utils.ts'
import { ApiError } from '../../http/errors.ts'
import { actorOf } from '../../http/identity.ts'
import type { AppDependencies } from '../../http/types.ts'
import { parseBody } from '../../http/validation.ts'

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
      interfaces: services.db
        .select()
        .from(networkInterfaces)
        .where(eq(networkInterfaces.monitored, true))
        .all(),
    })
  })

  app.get('/api/v1/services', (c) => {
    const rows = services.db
      .select({ service: servicesTable, machineName: machines.displayName })
      .from(servicesTable)
      .innerJoin(machines, eq(machines.id, servicesTable.machineId))
      .orderBy(asc(machines.displayName), asc(servicesTable.name))
      .all()
    return c.json(
      rows.map((row) => ({
        ...services.machines.serviceDto(row.service),
        machineName: row.machineName,
      })),
    )
  })

  app.patch('/api/v1/services/:machineId/:name', requireAdmin(), async (c) => {
    const machineId = c.req.param('machineId')
    const name = decodeURIComponent(c.req.param('name'))
    const body = parseBody(
      z.object({ monitored: z.boolean().optional(), ignored: z.boolean().optional() }),
      await c.req.json(),
    )
    const updated = services.db
      .update(servicesTable)
      .set({ ...body, updatedAt: Date.now() })
      .where(and(eq(servicesTable.machineId, machineId), eq(servicesTable.name, name)))
      .run()
    if (changesOf(updated) === 0) throw new ApiError(404, 'not_found', 'Service not found')
    services.bus.emit('service.changed', { machineId })
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'service.updated',
      { type: 'service', id: name },
      { machineId, ...body },
    )
    return c.json({ updated: true })
  })

  app.get('/api/v1/containers', (c) => {
    const rows = services.db
      .select({ container: containers, machineName: machines.displayName })
      .from(containers)
      .innerJoin(machines, eq(machines.id, containers.machineId))
      .orderBy(asc(machines.displayName), asc(containers.name))
      .all()
    return c.json(
      rows.map((row) => ({
        ...services.machines.containerDto(row.container),
        machineName: row.machineName,
      })),
    )
  })

  app.get('/api/v1/events', (c) => {
    const limit = Math.min(Number(c.req.query('limit') ?? 100), 500)
    const machineId = c.req.query('machineId')
    const base = services.db
      .select({ event: availabilityEvents, machineName: machines.displayName })
      .from(availabilityEvents)
      .innerJoin(machines, eq(machines.id, availabilityEvents.machineId))
    const rows = (machineId ? base.where(eq(availabilityEvents.machineId, machineId)) : base)
      .orderBy(desc(availabilityEvents.at))
      .limit(limit)
      .all()
    return c.json(
      rows.map((row) => ({
        ...services.machines.eventDto(row.event),
        machineName: row.machineName,
      })),
    )
  })
}
