import { randomUUID } from 'node:crypto'
import { providerQuotaGroups, providerQuotaMembers } from '@monitoring/database'
import { eq } from 'drizzle-orm'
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
    const id = randomUUID()
    const now = Date.now()
    services.db.transaction((tx) => {
      tx.insert(providerQuotaGroups)
        .values({
          id,
          name: body.name,
          provider: body.provider,
          monthlyOutboundLimitBytes: body.monthlyOutboundLimitBytes ?? null,
          monthlyInboundLimitBytes: body.monthlyInboundLimitBytes ?? null,
          resetDay: body.resetDay ?? 1,
          softThresholdPct: body.softThresholdPct ?? 80,
          notes: body.notes ?? null,
          createdAt: now,
          updatedAt: now,
        })
        .run()
      for (const machineId of body.machineIds ?? []) {
        tx.insert(providerQuotaMembers)
          .values({ groupId: id, machineId })
          .onConflictDoNothing()
          .run()
      }
    })
    return c.json(services.quotas.list().find((group) => group.id === id))
  })

  app.patch('/api/v1/quotas/:id', requireAdmin(), async (c) => {
    const body = parseBody(quotaSchema.partial(), await c.req.json())
    const id = c.req.param('id')
    const values: Record<string, unknown> = { updatedAt: Date.now() }
    for (const field of [
      'name',
      'provider',
      'monthlyOutboundLimitBytes',
      'monthlyInboundLimitBytes',
      'resetDay',
      'softThresholdPct',
      'notes',
    ] as const) {
      if (body[field] !== undefined) values[field] = body[field]
    }
    services.db.transaction((tx) => {
      tx.update(providerQuotaGroups).set(values).where(eq(providerQuotaGroups.id, id)).run()
      if (body.machineIds) {
        tx.delete(providerQuotaMembers).where(eq(providerQuotaMembers.groupId, id)).run()
        for (const machineId of body.machineIds) {
          tx.insert(providerQuotaMembers)
            .values({ groupId: id, machineId })
            .onConflictDoNothing()
            .run()
        }
      }
    })
    const group = services.quotas.list().find((item) => item.id === id)
    if (!group) throw new ApiError(404, 'not_found', 'Quota group not found')
    return c.json(group)
  })

  app.delete('/api/v1/quotas/:id', requireAdmin(), (c) => {
    services.db
      .delete(providerQuotaGroups)
      .where(eq(providerQuotaGroups.id, c.req.param('id')))
      .run()
    return c.json({ removed: true })
  })
}
