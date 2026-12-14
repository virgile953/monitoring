import { alertRules } from '@monitoring/database'
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { z } from 'zod'
import { requireAdmin } from '../../auth/middleware.ts'
import type { AppEnv } from '../../auth/types.ts'
import { changesOf } from '../../db-utils.ts'
import { ApiError } from '../../http/errors.ts'
import { actorOf } from '../../http/identity.ts'
import type { AppDependencies } from '../../http/types.ts'
import { parseBody } from '../../http/validation.ts'

const rulePatchSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  enabled: z.boolean().optional(),
  severity: z.enum(['info', 'warning', 'critical']).optional(),
  threshold: z.number().nullable().optional(),
  durationSeconds: z.number().int().min(0).max(86_400).optional(),
  cooldownSeconds: z.number().int().min(0).max(604_800).optional(),
  recoveryThreshold: z.number().nullable().optional(),
  machineSelector: z.record(z.string(), z.unknown()).optional(),
  maintenanceWindows: z.array(z.record(z.string(), z.unknown())).optional(),
  destinationIds: z.array(z.string()).optional(),
})

export function registerIncidentRoutes(app: Hono<AppEnv>, deps: AppDependencies): void {
  const { services } = deps

  app.get('/api/v1/incidents', (c) => {
    const limit = Math.min(Number(c.req.query('limit') ?? 100), 500)
    return c.json(
      services.incidents.list({
        status: c.req.query('status'),
        severity: c.req.query('severity'),
        machineId: c.req.query('machineId'),
        limit,
      }),
    )
  })

  app.get('/api/v1/incidents/:id', (c) => {
    const incident = services.incidents.get(c.req.param('id'))
    if (!incident) throw new ApiError(404, 'not_found', 'Incident not found')
    return c.json(incident)
  })

  app.post('/api/v1/incidents/:id/acknowledge', requireAdmin(), (c) => {
    const incident = services.incidents.acknowledge(c.req.param('id'), actorOf(c))
    if (!incident) throw new ApiError(404, 'not_found', 'Incident not found')
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'incident.acknowledged',
      { type: 'incident', id: c.req.param('id') },
    )
    return c.json(incident)
  })

  app.post('/api/v1/incidents/:id/resolve', requireAdmin(), (c) => {
    const incident = services.incidents.resolveManual(c.req.param('id'), actorOf(c))
    if (!incident) throw new ApiError(404, 'not_found', 'Incident not found')
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'incident.resolved',
      { type: 'incident', id: c.req.param('id') },
    )
    return c.json(incident)
  })

  app.get('/api/v1/alert-rules', (c) => c.json(services.alerts.rules()))

  app.patch('/api/v1/alert-rules/:id', requireAdmin(), async (c) => {
    const patch = parseBody(rulePatchSchema, await c.req.json())
    const now = Date.now()
    const result = services.db
      .update(alertRules)
      .set({ ...patch, updatedAt: now })
      .where(eq(alertRules.id, c.req.param('id')))
      .run()
    if (changesOf(result) === 0) throw new ApiError(404, 'not_found', 'Alert rule not found')
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'alert_rule.updated',
      { type: 'alert_rule', id: c.req.param('id') },
      { fields: Object.keys(patch) },
    )
    void services.alerts.evaluate()
    const rule = services.db
      .select()
      .from(alertRules)
      .where(eq(alertRules.id, c.req.param('id')))
      .get()
    if (!rule) throw new ApiError(404, 'not_found', 'Alert rule not found')
    return c.json(services.alerts.ruleDto(rule))
  })
}
