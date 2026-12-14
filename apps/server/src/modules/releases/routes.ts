import type { Hono } from 'hono'
import { z } from 'zod'
import { requireAdmin, requireFreshSession } from '../../auth/middleware.ts'
import type { AppEnv } from '../../auth/types.ts'
import { ApiError } from '../../http/errors.ts'
import { actorOf } from '../../http/identity.ts'
import type { AppDependencies } from '../../http/types.ts'
import { parseBody } from '../../http/validation.ts'

const previewSchema = z.object({
  releaseId: z.string().uuid(),
  machineIds: z.array(z.string().uuid()).max(500).optional(),
})

const rolloutSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  releaseId: z.string().uuid(),
  machineIds: z.array(z.string().uuid()).min(1).max(500),
  canaryMachineId: z.string().uuid().nullable().optional(),
  stopOnFailure: z.boolean().default(true),
  deferOffline: z.boolean().default(false),
  deferredUntil: z.number().int().nullable().optional(),
})

export function registerReleaseRoutes(app: Hono<AppEnv>, deps: AppDependencies): void {
  const { services } = deps

  app.get('/api/v1/agent-releases', (c) => c.json(services.releases.list()))

  app.get('/api/v1/agent-releases/fleet', (c) => c.json(services.releases.fleet()))

  app.post('/api/v1/agent-releases/preview', requireAdmin(), async (c) => {
    const body = parseBody(previewSchema, await c.req.json())
    try {
      return c.json(services.releases.preview(body))
    } catch (error) {
      throw new ApiError(
        404,
        'release_not_found',
        error instanceof Error ? error.message : 'Release not found',
      )
    }
  })

  app.get('/api/v1/rollouts', (c) =>
    c.json(services.rollouts.list(Math.min(Number(c.req.query('limit') ?? 50), 200))),
  )

  app.get('/api/v1/rollouts/:id', (c) => c.json(services.rollouts.get(c.req.param('id'))))

  app.post('/api/v1/rollouts', requireAdmin(), requireFreshSession(), async (c) => {
    const body = parseBody(rolloutSchema, await c.req.json())
    const rollout = await services.rollouts.create({ ...body, actor: actorOf(c) })
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'rollout.create',
      { type: 'rollout', id: rollout.id },
      { releaseId: body.releaseId, machines: body.machineIds.length },
    )
    return c.json(rollout)
  })

  app.post('/api/v1/rollouts/:id/:action', requireAdmin(), requireFreshSession(), (c) => {
    const id = c.req.param('id')
    const action = c.req.param('action')
    const actor = actorOf(c)
    const rollout =
      action === 'pause'
        ? services.rollouts.pause(id, actor)
        : action === 'resume'
          ? services.rollouts.resume(id, actor)
          : action === 'cancel'
            ? services.rollouts.cancel(id, actor)
            : action === 'retry-failed'
              ? services.rollouts.retryFailed(id, actor)
              : null
    if (!rollout) throw new ApiError(404, 'not_found', 'Unknown rollout action')
    services.audit.log({ type: 'user', id: actor, ip: c.get('clientIp') }, `rollout.${action}`, {
      type: 'rollout',
      id,
    })
    return c.json(rollout)
  })
}
