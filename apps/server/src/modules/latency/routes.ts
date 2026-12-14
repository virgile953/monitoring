import type { Hono } from 'hono'
import { z } from 'zod'
import { requireAdmin, requireFreshSession } from '../../auth/middleware.ts'
import type { AppEnv } from '../../auth/types.ts'
import { actorOf } from '../../http/identity.ts'
import type { AppDependencies } from '../../http/types.ts'
import { parseBody } from '../../http/validation.ts'

const latencyTargetSchema = z.object({
  sourceMachineId: z.string().uuid(),
  targetMachineId: z.string().uuid(),
  transport: z.enum(['tailscale', 'lan', 'private', 'public']),
  method: z.enum(['icmp', 'tcp', 'tailscale']),
  address: z.string().trim().min(2).max(64),
  port: z.number().int().min(1).max(65535).nullable().optional(),
})

export function registerLatencyRoutes(app: Hono<AppEnv>, deps: AppDependencies): void {
  const { services } = deps

  app.get('/api/v1/latency/matrix', (c) => {
    const list = (value: string | undefined) =>
      value
        ? value
            .split(',')
            .map((id) => id.trim())
            .filter(Boolean)
        : undefined
    return c.json(
      services.latency.matrix({
        transport: c.req.query('transport') ?? 'tailscale',
        sourceIds: list(c.req.query('sourceIds')),
        targetIds: list(c.req.query('targetIds')),
      }),
    )
  })

  app.get('/api/v1/latency/targets', (c) =>
    c.json(services.latency.targets(c.req.query('sourceMachineId'))),
  )

  app.post('/api/v1/latency/targets', requireAdmin(), requireFreshSession(), async (c) => {
    const body = parseBody(latencyTargetSchema, await c.req.json())
    return c.json(services.latency.addTarget({ ...body, actor: actorOf(c) }))
  })

  app.patch('/api/v1/latency/targets/:id', requireAdmin(), requireFreshSession(), async (c) => {
    const body = parseBody(z.object({ enabled: z.boolean() }), await c.req.json())
    return c.json(services.latency.setTargetEnabled(c.req.param('id'), body.enabled, actorOf(c)))
  })

  app.delete('/api/v1/latency/targets/:id', requireAdmin(), requireFreshSession(), (c) => {
    services.latency.removeTarget(c.req.param('id'))
    return c.json({ removed: true })
  })

  app.get('/api/v1/latency/history', (c) => {
    const from = Number(c.req.query('from') ?? Date.now() - 24 * 3_600_000)
    const to = Number(c.req.query('to') ?? Date.now())
    return c.json(
      services.latency.history({
        sourceMachineId: c.req.query('sourceMachineId') ?? '',
        targetMachineId: c.req.query('targetMachineId') ?? '',
        transport: c.req.query('transport') ?? undefined,
        method: c.req.query('method') ?? undefined,
        from,
        to,
        resolution: c.req.query('resolution') ?? 'auto',
      }),
    )
  })

  app.post('/api/v1/latency/refresh', requireAdmin(), requireFreshSession(), async (c) => {
    const body = parseBody(
      z.object({ machineIds: z.array(z.string().uuid()).max(200).optional() }),
      await c.req.json().catch(() => ({})),
    )
    const ids = body.machineIds?.length
      ? body.machineIds
      : services.latency
          .matrix({ transport: 'all' })
          .machines.filter((machine) => machine.status === 'online')
          .map((machine) => machine.id)
    const jobs = ids.map((machineId) =>
      services.operations.createOperation({
        machineId,
        actionId: 'agent.latency_refresh',
        params: {},
        actor: actorOf(c),
      }),
    )
    return c.json({ jobs: jobs.map((job) => job.id) })
  })
}
