import type { Hono } from 'hono'
import { z } from 'zod'
import { requireAdmin } from '../../auth/middleware.ts'
import type { AppEnv } from '../../auth/types.ts'
import { ApiError } from '../../http/errors.ts'
import type { AppDependencies } from '../../http/types.ts'
import { parseBody } from '../../http/validation.ts'

const quotaSchema = z.object({
  name: z.string().trim().min(1).max(60),
  provider: z.string().max(64).default('custom'),
  monthlyOutboundLimitBytes: z.number().int().min(0).nullable().optional(),
  monthlyInboundLimitBytes: z.number().int().min(0).nullable().optional(),
  resetDay: z.number().int().min(1).max(28).optional(),
  softThresholdPct: z.number().min(1).max(100).optional(),
  notes: z.string().max(1000).nullable().optional(),
  machineIds: z.array(z.string()).max(200).optional(),
})

export function registerQuotaRoutes(app: Hono<AppEnv>, deps: AppDependencies): void {
  const { services } = deps

  app.get('/api/v1/quotas', (c) => c.json(services.quotas.list()))

  app.post('/api/v1/quotas', requireAdmin(), async (c) => {
    const body = parseBody(quotaSchema, await c.req.json())
    return c.json(services.quotas.createGroup(body))
  })

  app.patch('/api/v1/quotas/:id', requireAdmin(), async (c) => {
    const body = parseBody(quotaSchema.partial(), await c.req.json())
    const group = services.quotas.updateGroup(c.req.param('id'), body)
    if (!group) throw new ApiError(404, 'not_found', 'Quota group not found')
    return c.json(group)
  })

  app.delete('/api/v1/quotas/:id', requireAdmin(), (c) => {
    services.quotas.removeGroup(c.req.param('id'))
    return c.json({ removed: true })
  })
}
