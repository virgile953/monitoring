import type { Hono } from 'hono'
import { z } from 'zod'
import { requireAdmin, requireFreshSession } from '../../auth/middleware.ts'
import type { AppEnv } from '../../auth/types.ts'
import { ApiError } from '../../http/errors.ts'
import { actorOf } from '../../http/identity.ts'
import type { AppDependencies } from '../../http/types.ts'
import { parseBody } from '../../http/validation.ts'

const destinationSchema = z.object({
  name: z.string().trim().min(1).max(60),
  type: z.enum(['webhook', 'discord', 'telegram', 'smtp']),
  enabled: z.boolean().default(true),
  config: z.record(z.string(), z.unknown()),
})

const destinationUpdateSchema = destinationSchema.partial()

export function registerNotificationRoutes(app: Hono<AppEnv>, deps: AppDependencies): void {
  const { services } = deps

  app.get('/api/v1/notifications', (c) => c.json(services.notifications.list()))

  app.post('/api/v1/notifications', requireAdmin(), async (c) => {
    const body = parseBody(destinationSchema, await c.req.json())
    const result = services.notifications.create(body)
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'notification.created',
      { type: 'notification', id: result.id },
      { type: body.type },
    )
    return c.json(result)
  })

  app.patch('/api/v1/notifications/:id', requireAdmin(), async (c) => {
    const body = parseBody(destinationUpdateSchema, await c.req.json())
    const result = services.notifications.update(c.req.param('id'), body)
    if (!result) throw new ApiError(404, 'not_found', 'Notification destination not found')
    return c.json(result)
  })

  app.delete('/api/v1/notifications/:id', requireAdmin(), (c) => {
    services.notifications.remove(c.req.param('id'))
    return c.json({ removed: true })
  })

  app.post('/api/v1/notifications/:id/test', requireAdmin(), requireFreshSession(), async (c) => {
    const result = await services.notifications.test(c.req.param('id'))
    return c.json(result)
  })
}
