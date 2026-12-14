import type { Hono } from 'hono'
import { z } from 'zod'
import { requireAdmin, requireFreshSession } from '../../auth/middleware.ts'
import type { AppEnv } from '../../auth/types.ts'
import { actorOf } from '../../http/identity.ts'
import type { AppDependencies } from '../../http/types.ts'
import { parseBody } from '../../http/validation.ts'

const tokenSchema = z.object({
  label: z.string().trim().min(1).max(60),
  ttlSeconds: z.number().int().min(60).max(86_400).default(3600),
  autoApprove: z.boolean().default(false),
  machineId: z.string().nullable().optional(),
  kind: z.enum(['enroll', 'recover']).default('enroll'),
})

export function registerEnrollmentTokenRoutes(app: Hono<AppEnv>, deps: AppDependencies): void {
  const { services } = deps

  app.get('/api/v1/enrollment-tokens', requireAdmin(), (c) =>
    c.json(services.enrollment.listTokens()),
  )

  app.post('/api/v1/enrollment-tokens', requireAdmin(), requireFreshSession(), async (c) => {
    const body = parseBody(tokenSchema, await c.req.json())
    const token = services.enrollment.createToken({ ...body, createdBy: actorOf(c) })
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'enrollment_token.created',
      { type: 'enrollment_token', id: token.id },
      { machineId: body.machineId ?? null, kind: body.kind, ttlSeconds: body.ttlSeconds },
    )
    return c.json(token)
  })

  app.delete('/api/v1/enrollment-tokens/:id', requireAdmin(), requireFreshSession(), (c) => {
    services.enrollment.revokeToken(c.req.param('id'))
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'enrollment_token.revoked',
      { type: 'enrollment_token', id: c.req.param('id') },
    )
    return c.json({ revoked: true })
  })
}
