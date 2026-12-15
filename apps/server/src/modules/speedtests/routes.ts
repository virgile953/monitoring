import type { SpeedtestLaunchOverrides } from '@monitoring/protocol'
import {
  SPEEDTEST_DIRECTION_MODES,
  SPEEDTEST_DURATION_MAX_SECONDS,
  SPEEDTEST_DURATION_MIN_SECONDS,
  SPEEDTEST_IP_VERSIONS,
  SPEEDTEST_PROVIDER_TYPES,
  SPEEDTEST_SERVER_CLASSIFICATIONS,
  SPEEDTEST_SERVER_IP_VERSIONS,
  SPEEDTEST_SERVER_SELECTION_STRATEGIES,
  SPEEDTEST_TRANSPORTS,
} from '@monitoring/protocol'
import type { Hono } from 'hono'
import { z } from 'zod'
import { requireAdmin, requireAuth, requireFreshSession } from '../../auth/middleware.ts'
import type { AppEnv } from '../../auth/types.ts'
import { ApiError } from '../../http/errors.ts'
import { actorOf } from '../../http/identity.ts'
import type { AppDependencies } from '../../http/types.ts'
import { parseBody } from '../../http/validation.ts'

const speedtestStartSchema = z
  .object({
    provider: z.string().trim().min(1).max(64).optional(),
    host: z.string().trim().min(1).max(253).optional(),
    port: z.number().int().min(1).max(65535).optional(),
    portExpression: z.string().trim().min(1).max(2048).optional(),
    durationSeconds: z
      .number()
      .int()
      .min(SPEEDTEST_DURATION_MIN_SECONDS)
      .max(SPEEDTEST_DURATION_MAX_SECONDS)
      .optional(),
    mode: z.enum(['iperf3', 'http']).optional(),
    transport: z.enum(SPEEDTEST_TRANSPORTS).optional(),
    serverSelection: z.enum(SPEEDTEST_SERVER_SELECTION_STRATEGIES).optional(),
    preferredServerId: z.string().trim().min(1).max(64).optional(),
    serverId: z.string().trim().min(1).max(64).optional(),
    direction: z.enum(SPEEDTEST_DIRECTION_MODES).optional(),
    downloadDurationSeconds: z.number().int().min(1).max(60).optional(),
    uploadDurationSeconds: z.number().int().min(1).max(60).optional(),
    warmupSeconds: z.number().int().min(0).max(60).optional(),
    streams: z.number().int().min(1).max(256).optional(),
    reportingIntervalMs: z.number().int().min(100).max(5000).optional(),
    ipVersion: z.enum(SPEEDTEST_IP_VERSIONS).optional(),
    interfaceName: z.string().trim().max(64).nullable().optional(),
    connectionTimeoutMs: z.number().int().min(500).max(30000).optional(),
    confirmHighBandwidth: z.boolean().optional(),
  })
  .strict()

const speedtestServerSchema = z
  .object({
    id: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'Use lowercase letters, digits and dashes'),
    name: z.string().trim().min(1).max(60),
    provider: z.literal('external-iperf3'),
    host: z.string().trim().min(1).max(253),
    portExpression: z.string().trim().min(1).max(2048),
    transports: z.array(z.enum(SPEEDTEST_TRANSPORTS)).min(1),
    country: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{2}$/, 'Use a two-letter country code'),
    city: z.string().trim().max(60).nullable(),
    region: z.string().trim().max(60).nullable(),
    capacityMbps: z.number().int().min(0).max(1_000_000).nullable(),
    ipVersions: z.array(z.enum(SPEEDTEST_SERVER_IP_VERSIONS)).min(1),
    directions: z.array(z.enum(['download', 'upload'])).min(1),
    maxDurationSeconds: z.number().int().min(1).max(3600).nullable(),
    maxStreams: z.number().int().min(1).max(256).nullable(),
    maxBitrateMbps: z.number().int().min(1).max(1_000_000).nullable(),
    priority: z.number().int().min(0).max(1_000_000),
    enabled: z.boolean(),
    classification: z.enum(SPEEDTEST_SERVER_CLASSIFICATIONS),
    documentationUrl: z.string().trim().url().max(500).nullable(),
    notes: z.string().trim().max(2000).nullable(),
  })
  .strict()

const speedtestMachineDefaultsSchema = z
  .object({
    provider: z.enum(SPEEDTEST_PROVIDER_TYPES).optional(),
    transport: z.enum(SPEEDTEST_TRANSPORTS).optional(),
    serverSelection: z.enum(SPEEDTEST_SERVER_SELECTION_STRATEGIES).optional(),
    preferredServerId: z.string().trim().max(64).nullable().optional(),
    direction: z.enum(SPEEDTEST_DIRECTION_MODES).optional(),
    downloadDurationSeconds: z.number().int().min(1).max(60).optional(),
    uploadDurationSeconds: z.number().int().min(1).max(60).optional(),
    warmupSeconds: z.number().int().min(0).max(60).optional(),
    streams: z.number().int().min(1).max(256).optional(),
    reportingIntervalMs: z.number().int().min(100).max(5000).optional(),
    ipVersion: z.enum(SPEEDTEST_IP_VERSIONS).optional(),
    interfaceName: z.string().trim().max(64).nullable().optional(),
    connectionTimeoutMs: z.number().int().min(500).max(30000).optional(),
    maxAggregateBitrateMbps: z.number().int().min(1).max(1_000_000).nullable().optional(),
    maxEstimatedTrafficBytes: z
      .number()
      .int()
      .min(1)
      .max(10 ** 15)
      .optional(),
  })
  .strict()

const reorderSchema = z
  .object({ ids: z.array(z.string().trim().min(1).max(64)).min(1).max(500) })
  .strict()

const enabledSchema = z.object({ enabled: z.boolean() }).strict()

const probeSchema = z.object({ machineId: z.string().uuid() }).strict()

export function registerSpeedtestRoutes(app: Hono<AppEnv>, deps: AppDependencies): void {
  const { services, speedtestLimiter } = deps

  app.get('/api/v1/machines/:id/speedtests', (c) => {
    const requested = Number(c.req.query('limit') ?? 20)
    return c.json(services.speedtests.recent(c.req.param('id'), requested))
  })

  app.post('/api/v1/machines/:id/speedtests/preview', requireAuth(), async (c) => {
    const id = c.req.param('id')
    const body = parseBody(speedtestStartSchema, await c.req.json().catch(() => ({})))
    return c.json(services.speedtests.preview(id, body))
  })

  app.post('/api/v1/machines/:id/speedtests', requireAdmin(), requireFreshSession(), async (c) => {
    const id = c.req.param('id')
    const actor = actorOf(c)
    const body = parseBody(speedtestStartSchema, await c.req.json().catch(() => ({})))
    const actorLimit = speedtestLimiter.check(`speedtest:actor:${actor}`, {
      limit: 6,
      windowMs: 60_000,
    })
    if (!actorLimit.allowed) {
      c.header('retry-after', String(actorLimit.retryAfterSeconds))
      throw new ApiError(429, 'rate_limited', 'Too many speedtest requests; try again shortly')
    }
    const machineLimit = speedtestLimiter.check(`speedtest:machine:${id}`, {
      limit: 3,
      windowMs: 60_000,
    })
    if (!machineLimit.allowed) {
      c.header('retry-after', String(machineLimit.retryAfterSeconds))
      throw new ApiError(429, 'rate_limited', 'Too many speedtests for this machine')
    }
    const targetConfig = services.speedtestSettings.effective(id, body as SpeedtestLaunchOverrides)
    if (targetConfig.provider === 'custom' && targetConfig.customHost) {
      // Resolve here so a DNS name cannot point the agent at a private or
      // metadata address. The agent resolves again before connecting.
      await services.speedtestSettings.assertResolvedTargetPolicy(targetConfig.customHost, {
        allowPrivateTargets: targetConfig.settings.allowPrivateTargets,
        trustedPrivateCidrs: targetConfig.settings.trustedPrivateCidrs,
      })
    }
    const test = services.speedtests.begin({ machineId: id, actor, ...body })
    services.audit.log(
      { type: 'user', id: actor, ip: c.get('clientIp') },
      'speedtest.start',
      { type: 'machine', id },
      {
        testId: test.id,
        target: test.target,
        targetKind: test.targetKind,
        provider: test.provider,
        targetHost: test.targetHost,
        targetPort: test.targetPort,
        durationSeconds: test.durationSeconds,
        mode: test.mode,
      },
    )
    return c.json(test, 202)
  })

  app.post(
    '/api/v1/machines/:id/speedtests/:testId/cancel',
    requireAdmin(),
    requireFreshSession(),
    async (c) => {
      const id = c.req.param('id')
      const actor = actorOf(c)
      const test = services.speedtests.cancel(id, c.req.param('testId'), actor)
      services.audit.log(
        { type: 'user', id: actor, ip: c.get('clientIp') },
        'speedtest.cancel',
        { type: 'machine', id },
        { testId: test.id },
      )
      return c.json(test)
    },
  )

  app.get('/api/v1/machines/:id/speedtest-defaults', requireAuth(), (c) => {
    const id = c.req.param('id')
    return c.json(services.speedtestSettings.machineDefaults(id))
  })

  app.patch(
    '/api/v1/machines/:id/speedtest-defaults',
    requireAdmin(),
    requireFreshSession(),
    async (c) => {
      const id = c.req.param('id')
      const body = parseBody(speedtestMachineDefaultsSchema, await c.req.json().catch(() => ({})))
      const defaults = services.speedtestSettings.saveMachineDefaults(id, body, actorOf(c))
      services.audit.log(
        { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
        'speedtest.machine_defaults.updated',
        { type: 'machine', id },
        { fields: Object.keys(body) },
      )
      return c.json(defaults)
    },
  )

  // -----------------------------------------------------------------------
  // External speedtest server registry
  // -----------------------------------------------------------------------

  app.get('/api/v1/speedtest/servers', requireAuth(), (c) =>
    c.json(services.speedtestSettings.listServers()),
  )

  app.post('/api/v1/speedtest/servers', requireAdmin(), requireFreshSession(), async (c) => {
    const body = parseBody(speedtestServerSchema, await c.req.json().catch(() => ({})))
    const server = services.speedtestSettings.createServer(body)
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'speedtest.server.created',
      { type: 'speedtest_server', id: server.id },
      { host: server.host, ports: server.portExpression },
    )
    return c.json(server, 201)
  })

  app.post(
    '/api/v1/speedtest/servers/restore-builtins',
    requireAdmin(),
    requireFreshSession(),
    (c) => {
      const result = services.speedtestSettings.restoreBuiltins()
      services.audit.log(
        { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
        'speedtest.registry.restored',
        { type: 'speedtest_registry', id: 'builtins' },
        result,
      )
      return c.json(result)
    },
  )

  app.post('/api/v1/speedtest/servers/reset', requireAdmin(), requireFreshSession(), async (c) => {
    const body = await c.req.json().catch(() => ({}))
    if (!z.object({ confirm: z.literal('RESET') }).safeParse(body).success) {
      throw new ApiError(
        400,
        'confirmation_required',
        'Send {"confirm":"RESET"} to reset the registry',
      )
    }
    const result = services.speedtestSettings.resetRegistry()
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'speedtest.registry.reset',
      { type: 'speedtest_registry', id: 'all' },
      result,
    )
    return c.json(result)
  })

  app.patch(
    '/api/v1/speedtest/servers/reorder',
    requireAdmin(),
    requireFreshSession(),
    async (c) => {
      const body = parseBody(reorderSchema, await c.req.json().catch(() => ({})))
      return c.json(services.speedtestSettings.reorder(body.ids))
    },
  )

  app.get('/api/v1/speedtest/servers/:serverId', requireAuth(), (c) =>
    c.json(services.speedtestSettings.server(c.req.param('serverId'))),
  )

  app.patch(
    '/api/v1/speedtest/servers/:serverId/enabled',
    requireAdmin(),
    requireFreshSession(),
    async (c) => {
      const body = parseBody(enabledSchema, await c.req.json().catch(() => ({})))
      const server = services.speedtestSettings.setEnabled(c.req.param('serverId'), body.enabled)
      services.audit.log(
        { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
        'speedtest.server.enabled',
        { type: 'speedtest_server', id: server.id },
        { enabled: server.enabled },
      )
      return c.json(server)
    },
  )

  app.patch(
    '/api/v1/speedtest/servers/:serverId',
    requireAdmin(),
    requireFreshSession(),
    async (c) => {
      const serverId = c.req.param('serverId')
      const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
      const body = parseBody(speedtestServerSchema, { ...raw, id: serverId })
      const server = services.speedtestSettings.updateServer(serverId, body)
      services.audit.log(
        { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
        'speedtest.server.updated',
        { type: 'speedtest_server', id: server.id },
        { host: server.host, ports: server.portExpression, enabled: server.enabled },
      )
      return c.json(server)
    },
  )

  app.delete('/api/v1/speedtest/servers/:serverId', requireAdmin(), requireFreshSession(), (c) => {
    const serverId = c.req.param('serverId')
    services.speedtestSettings.deleteServer(serverId)
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'speedtest.server.deleted',
      { type: 'speedtest_server', id: serverId },
      {},
    )
    return c.body(null, 204)
  })

  app.post(
    '/api/v1/speedtest/servers/:serverId/duplicate',
    requireAdmin(),
    requireFreshSession(),
    (c) => {
      const server = services.speedtestSettings.duplicateServer(c.req.param('serverId'))
      services.audit.log(
        { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
        'speedtest.server.duplicated',
        { type: 'speedtest_server', id: server.id },
        { source: c.req.param('serverId') },
      )
      return c.json(server, 201)
    },
  )

  app.get('/api/v1/speedtest/servers/:serverId/results', requireAuth(), (c) => {
    const limit = Number(c.req.query('limit') ?? 10)
    return c.json(services.speedtests.recentForServer(c.req.param('serverId'), limit))
  })

  app.post(
    '/api/v1/speedtest/servers/:serverId/probe',
    requireAdmin(),
    requireFreshSession(),
    async (c) => {
      const body = parseBody(probeSchema, await c.req.json().catch(() => ({})))
      const result = services.speedtests.probeServer({
        serverId: c.req.param('serverId'),
        machineId: body.machineId,
        actor: actorOf(c),
      })
      services.audit.log(
        { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
        'speedtest.server.probe',
        { type: 'speedtest_server', id: result.serverId },
        { machineId: result.machineId, ports: result.ports },
      )
      return c.json(result, 202)
    },
  )

  app.get('/api/v1/speedtest/servers/:serverId/probes', requireAuth(), (c) => {
    const limit = Number(c.req.query('limit') ?? 5)
    return c.json(services.speedtests.probeResults(c.req.param('serverId'), limit))
  })
}
