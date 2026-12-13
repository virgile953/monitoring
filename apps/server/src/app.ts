import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import {
  alertRules,
  availabilityEvents,
  containers,
  diskIoSamples,
  enrollmentTokens,
  filesystemSamples,
  machines,
  networkInterfaceSamples,
  networkInterfaces,
  processSamples,
  processStates,
  providerQuotaGroups,
  providerQuotaMembers,
  services as servicesTable,
  telemetrySnapshots,
} from '@monitoring/database'
import type {
  AppSettingsDTO,
  SpeedtestLaunchOverrides,
  SpeedtestSettingsDTO,
} from '@monitoring/protocol'
import {
  type EnrollmentRequest,
  EnrollmentRequestSchema,
  SPEEDTEST_DIRECTION_MODES,
  SPEEDTEST_DURATION_MAX_SECONDS,
  SPEEDTEST_DURATION_MIN_SECONDS,
  SPEEDTEST_IP_VERSIONS,
  SPEEDTEST_PORT_STRATEGIES,
  SPEEDTEST_PROVIDER_TYPES,
  SPEEDTEST_SERVER_CLASSIFICATIONS,
  SPEEDTEST_SERVER_IP_VERSIONS,
  SPEEDTEST_SERVER_SELECTION_STRATEGIES,
  SPEEDTEST_TRANSPORTS,
} from '@monitoring/protocol'
import {
  AVAILABILITY_POLICIES,
  MACHINE_CATEGORIES,
  PROTOCOL_VERSION,
  resolutionForRange,
} from '@monitoring/shared'
import { hashToken } from '@monitoring/shared/crypto.ts'
import { and, asc, desc, eq, gte, lte, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import type { Auth } from './auth/config.ts'
import { authContext, requireAdmin, requireAuth, requireFreshSession } from './auth/middleware.ts'
import {
  csrfProtection,
  privateNetworkGate,
  requestContext,
  securityHeaders,
} from './auth/security.ts'
import type { AppEnv } from './auth/types.ts'
import type { AppConfig } from './config.ts'
import type { ServiceContainer } from './context.ts'
import { changesOf } from './db-utils.ts'
import type { Logger } from './logger.ts'
import { RateLimiter } from './rate-limit.ts'
import { getSettings, saveSettingsSection } from './settings.ts'

export class ApiError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 503,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

function parseBody<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    const issue = result.error.issues[0]
    throw new ApiError(
      400,
      'validation_error',
      issue ? `${issue.path.join('.')}: ${issue.message}` : 'Invalid request',
    )
  }
  return result.data
}

function actorOf(c: { get: (key: 'session') => AppEnv['Variables']['session'] }): string {
  return c.get('session')?.user.id ?? 'system'
}

function normalizedArch(input: string | null): 'amd64' | 'arm64' {
  if (input === 'arm64' || input === 'aarch64') return 'arm64'
  return 'amd64'
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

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

export function createApp(input: {
  config: AppConfig
  services: ServiceContainer
  auth: Auth
  logger: Logger
}) {
  const { config, services, auth, logger } = input
  const app = new Hono<AppEnv>()
  const enrollmentLimiter = new RateLimiter()
  const downloadLimiter = new RateLimiter()
  const speedtestLimiter = new RateLimiter()

  const enrichedMachineDetail = (id: string) => {
    const row = services.machines.requireRow(id)
    const detail = services.machines.detail(id)
    const latest = services.releases.latestCompatible(row.architecture ?? '')
    const releases = services.releases.list()
    return {
      ...detail,
      management: services.operations.management(row),
      actions: services.operations.actionsFor(row),
      authorizations: services.operations.authorizations(id),
      wol: services.operations.wol(id),
      recentOperations: services.operations.listJobs(id, 25),
      availableAgentReleases: releases.filter(
        (release) => release.arch === normalizedArch(row.architecture),
      ),
      latestAgentRelease: latest
        ? (releases.find((release) => release.id === latest.id) ?? null)
        : null,
    }
  }

  app.use('*', requestContext(config, logger))
  app.use('*', securityHeaders(config))
  app.use('*', privateNetworkGate(config))
  app.use('/api/v1/*', csrfProtection(config))
  app.use('/api/v1/*', authContext(auth))

  app.get('/api/v1/health', (c) =>
    c.json({ status: 'ok', version: '0.1.0', protocolVersion: PROTOCOL_VERSION, time: Date.now() }),
  )

  app.get('/api/v1/ready', (c) => {
    try {
      const row = services.db.select({ count: sql<number>`count(*)` }).from(machines).get()
      const storage = services.retention.storageStats()
      return c.json({
        status: 'ready',
        protocolVersion: PROTOCOL_VERSION,
        database: { reachable: true, machines: row?.count ?? 0, ...storage },
        time: Date.now(),
      })
    } catch (error) {
      return c.json({ status: 'not_ready', error: String(error) }, 503)
    }
  })

  // Better Auth owns its routes (sign-in, session, 2FA, admin user management).
  app.on(['GET', 'POST'], '/api/auth/*', (c) => auth.handler(c.req.raw))

  app.get('/api/v1/auth/me', requireAuth(), (c) => {
    const session = c.get('session')
    if (!session) throw new ApiError(401, 'unauthorized', 'Authentication required')
    return c.json({
      user: {
        id: session.user.id,
        email: session.user.email,
        name: session.user.name,
        role: session.user.role,
        twoFactorEnabled: session.user.twoFactorEnabled ?? false,
      },
      session: {
        id: session.session.id,
        createdAt: new Date(session.session.createdAt).getTime(),
        expiresAt: new Date(session.session.expiresAt).getTime(),
      },
    })
  })

  app.post('/api/v1/auth/logout', requireAuth(), async (c) => {
    await auth.api.signOut({ headers: c.req.raw.headers })
    return c.json({ ok: true })
  })

  // -----------------------------------------------------------------------
  // Agent enrollment and manual install (credential-gated, no session)
  // -----------------------------------------------------------------------

  app.post('/api/v1/agents/enroll', async (c) => {
    const remote = c.get('clientIp')
    const limit = enrollmentLimiter.check(`enroll:${remote}`, {
      limit: 10,
      windowMs: 60 * 60 * 1000,
    })
    if (!limit.allowed) {
      throw new ApiError(429, 'rate_limited', 'Too many enrollment attempts')
    }
    const request = parseBody(EnrollmentRequestSchema, await c.req.json()) as EnrollmentRequest
    try {
      const result = await services.enrollment.enroll({
        token: request.token,
        machineId: request.machineId ?? randomUUID(),
        hostname: request.hostname,
        os: request.os,
        osVersion: request.osVersion ?? '',
        kernel: request.kernel ?? '',
        arch: request.arch,
        agentVersion: request.agentVersion,
        protocolVersion: request.protocolVersion,
      })
      const machine = services.machines.getRow(result.machineId)
      services.audit.log(
        { type: 'agent', id: result.machineId, ip: c.get('clientIp') },
        'agent.enrolled',
        { type: 'machine', id: result.machineId },
        { protocolVersion: request.protocolVersion, agentVersion: request.agentVersion },
      )
      return c.json({
        machineId: result.machineId,
        credential: result.credential,
        serverTime: Date.now(),
        status: machine?.monitoringEnabled ? 'online' : 'pending',
        protocolVersion: PROTOCOL_VERSION,
        config: {
          intervals: {},
          enabledCollectors: [],
          monitoredServices: [],
          accountingInterfaces: [],
          dockerEnabled: false,
          updatesEnabled: true,
        },
      })
    } catch (error) {
      if (error instanceof Error && error.name === 'EnrollmentError') {
        const known = error as Error & { code: string; status: number }
        throw new ApiError(known.status as 400, known.code, error.message)
      }
      throw error
    }
  })

  async function tokenForDownload(raw: string | undefined): Promise<void> {
    if (!raw?.startsWith('enr_')) {
      throw new ApiError(401, 'invalid_token', 'A valid enrollment token is required')
    }
    const token = services.db
      .select()
      .from(enrollmentTokens)
      .where(eq(enrollmentTokens.tokenHash, hashToken(raw, config.machineTokenPepper)))
      .get()
    if (!token || token.usedAt !== null || token.expiresAt <= Date.now() || false) {
      throw new ApiError(
        401,
        'invalid_token',
        'Enrollment token is invalid, expired or already used',
      )
    }
  }

  app.get('/api/v1/agents/download', async (c) => {
    const remote = c.get('clientIp')
    const limit = downloadLimiter.check(`download:${remote}`, {
      limit: 60,
      windowMs: 60 * 60 * 1000,
    })
    if (!limit.allowed) throw new ApiError(429, 'rate_limited', 'Too many downloads')
    await tokenForDownload(c.req.query('token'))
    const arch = normalizedArch(c.req.query('arch') ?? null)
    const release = services.releases.latest(arch)
    if (!release) throw new ApiError(404, 'release_not_found', `No agent release for ${arch}`)
    if (!existsSync(release.artifactPath)) {
      throw new ApiError(503, 'artifact_missing', 'Agent artifact is missing on the server')
    }
    const file = Bun.file(release.artifactPath)
    return new Response(file, {
      headers: {
        'content-type': 'application/octet-stream',
        'content-length': String(file.size),
        'content-disposition': `attachment; filename="monitoring-agent-${release.version}-linux-${arch}"`,
        'x-checksum-sha256': release.checksum,
        'cache-control': 'no-store',
      },
    })
  })

  app.get('/install.sh', async (c) => {
    const token = c.req.query('token')
    await tokenForDownload(token)
    const base = config.appUrl.replace(/\/$/, '')
    const agentServer = (config.agentPublicUrl || base).replace(/\/$/, '')
    const script = installScript(base, agentServer, token ?? '')
    return new Response(script, {
      headers: { 'content-type': 'text/x-shellscript; charset=utf-8', 'cache-control': 'no-store' },
    })
  })

  app.get('/api/v1/agents/install-info', requireAuth(), (c) => {
    const base = config.appUrl.replace(/\/$/, '')
    return c.json({
      appUrl: base,
      agentUrl: config.agentPublicUrl,
      protocols: PROTOCOL_VERSION,
      arches: ['amd64', 'arm64'],
      installCommand: `curl -fsSL '${base}/install.sh?token=<ENROLLMENT_TOKEN>' | sudo sh`,
      uninstallCommand:
        'sudo systemctl disable --now monitoring-agent && sudo rm -f /etc/systemd/system/monitoring-agent.service /usr/local/bin/monitoring-agent && sudo rm -rf /etc/monitoring-agent /var/lib/monitoring-agent && sudo userdel monitoring-agent',
      rotateCommand: 'Create a recovery token for the machine, then run the install command again.',
    })
  })

  // -----------------------------------------------------------------------
  // Read-only monitoring data (authenticated viewers and administrators)
  // -----------------------------------------------------------------------

  app.use('/api/v1/*', requireAuth())

  app.get('/api/v1/overview', (c) => c.json(services.analytics.overview()))

  app.get('/api/v1/machines', (c) => {
    const rows = services.machines.listSummaries()
    const status = c.req.query('status')
    const category = c.req.query('category')
    const provider = c.req.query('provider')
    const tag = c.req.query('tag')
    const search = c.req.query('search')?.toLowerCase()
    const filtered = rows.filter((row) => {
      if (status && row.status !== status) return false
      if (category && row.category !== category) return false
      if (provider && row.provider !== provider) return false
      if (tag && !row.tags.includes(tag)) return false
      if (
        search &&
        !`${row.displayName} ${row.hostname} ${row.provider ?? ''}`.toLowerCase().includes(search)
      ) {
        return false
      }
      return true
    })
    return c.json({ machines: services.analytics.withSparklines(filtered) })
  })

  app.get('/api/v1/machines/:id', (c) => c.json(enrichedMachineDetail(c.req.param('id'))))

  app.get('/api/v1/machines/:id/latest', (c) => {
    const machineId = c.req.param('id')
    services.machines.requireRow(machineId)
    const snapshot = services.db
      .select()
      .from(telemetrySnapshots)
      .where(eq(telemetrySnapshots.machineId, machineId))
      .orderBy(desc(telemetrySnapshots.observedAt))
      .limit(1)
      .get()
    if (!snapshot) return c.json({ snapshot: null, filesystems: [], disks: [], network: [] })
    const scope = and(
      eq(filesystemSamples.machineId, machineId),
      eq(filesystemSamples.snapshotSequence, snapshot.sequence),
    )
    const diskScope = and(
      eq(diskIoSamples.machineId, machineId),
      eq(diskIoSamples.snapshotSequence, snapshot.sequence),
    )
    const networkScope = and(
      eq(networkInterfaceSamples.machineId, machineId),
      eq(networkInterfaceSamples.snapshotSequence, snapshot.sequence),
    )
    return c.json({
      snapshot: {
        observedAt: snapshot.observedAt,
        receivedAt: snapshot.receivedAt,
        cpuPct: snapshot.cpuPct,
        cpuUserPct: snapshot.cpuUserPct,
        cpuSystemPct: snapshot.cpuSystemPct,
        cpuIowaitPct: snapshot.cpuIowaitPct,
        cpuStealPct: snapshot.cpuStealPct,
        perCore: snapshot.perCore,
        load1: snapshot.load1,
        load5: snapshot.load5,
        load15: snapshot.load15,
        memoryTotalBytes: snapshot.memoryTotalBytes,
        memoryUsedBytes: snapshot.memoryUsedBytes,
        memoryAvailableBytes: snapshot.memoryAvailableBytes,
        memoryCachedBytes: snapshot.memoryCachedBytes,
        swapTotalBytes: snapshot.swapTotalBytes,
        swapUsedBytes: snapshot.swapUsedBytes,
        storageUsedBytes: snapshot.storageUsedBytes,
        storageTotalBytes: snapshot.storageTotalBytes,
        storagePct: snapshot.storagePct,
        temperatureMaxC: snapshot.temperatureMaxC,
        processCount: snapshot.processCount,
        uptimeSeconds: snapshot.uptimeSeconds,
        netRxBps: snapshot.netRxBps,
        netTxBps: snapshot.netTxBps,
        diskReadBps: snapshot.diskReadBps,
        diskWriteBps: snapshot.diskWriteBps,
      },
      filesystems: services.db.select().from(filesystemSamples).where(scope).all(),
      disks: services.db.select().from(diskIoSamples).where(diskScope).all(),
      network: services.db.select().from(networkInterfaceSamples).where(networkScope).all(),
    })
  })

  app.get('/api/v1/machines/:id/history', (c) => {
    const from = Number(c.req.query('from'))
    const to = Number(c.req.query('to'))
    const resolution = c.req.query('resolution') ?? 'auto'
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
      throw new ApiError(400, 'invalid_range', 'from and to are required epoch milliseconds')
    }
    return c.json(
      services.analytics.history(
        c.req.param('id'),
        from,
        to,
        resolution === 'auto'
          ? resolutionForRange(to - from)
          : (resolution as '5s' | '1m' | '15m' | '1h' | '1d'),
      ),
    )
  })

  app.get('/api/v1/machines/:id/processes', (c) => {
    const machineId = c.req.param('id')
    services.machines.requireRow(machineId)
    const cached = services.telemetry.latestProcesses(machineId)
    if (cached) return c.json({ snapshot: cached })
    const row = services.db
      .select()
      .from(processStates)
      .where(eq(processStates.machineId, machineId))
      .get()
    if (!row) return c.json({ snapshot: null })
    return c.json({
      snapshot: {
        machineId: row.machineId,
        observedAt: row.observedAt,
        receivedAt: row.receivedAt,
        totalProcessCount: row.totalProcessCount,
        processes: row.processes,
      },
    })
  })

  app.get('/api/v1/machines/:id/processes/history', (c) => {
    const machineId = c.req.param('id')
    services.machines.requireRow(machineId)
    const pid = Number(c.req.query('pid'))
    const startedAt = Number(c.req.query('startedAt'))
    const to = Number(c.req.query('to') ?? Date.now())
    const from = Number(c.req.query('from') ?? to - 3_600_000)
    if (!Number.isInteger(pid) || pid <= 0) {
      throw new ApiError(400, 'invalid_pid', 'pid must be a positive integer')
    }
    if (!Number.isFinite(startedAt) || startedAt < 0) {
      throw new ApiError(400, 'invalid_started_at', 'startedAt is required epoch milliseconds')
    }
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
      throw new ApiError(400, 'invalid_range', 'from and to are required epoch milliseconds')
    }
    const rows = services.db
      .select()
      .from(processSamples)
      .where(
        and(
          eq(processSamples.machineId, machineId),
          eq(processSamples.pid, pid),
          eq(processSamples.startedAt, startedAt),
          gte(processSamples.observedAt, from),
          lte(processSamples.observedAt, to),
        ),
      )
      .orderBy(asc(processSamples.observedAt))
      .limit(2000)
      .all()
    return c.json({
      machineId,
      pid,
      startedAt,
      from,
      to,
      points: rows.map((row) => ({
        t: row.observedAt,
        cpuPct: row.cpuPct,
        cpuLazyPct: row.cpuLazyPct,
        memoryBytes: row.memoryBytes,
        memoryPct: row.memoryPct,
      })),
    })
  })

  app.get('/api/v1/machines/:id/network-usage', (c) => {
    const from = Number(c.req.query('from'))
    const to = Number(c.req.query('to'))
    const hourly = c.req.query('granularity') !== 'daily'
    if (!Number.isFinite(from) || !Number.isFinite(to)) {
      throw new ApiError(400, 'invalid_range', 'from and to are required epoch milliseconds')
    }
    return c.json(
      services.analytics.networkUsage({ machineId: c.req.param('id'), from, to, hourly }),
    )
  })

  app.get('/api/v1/machines/:id/credentials', requireAdmin(), (c) =>
    c.json(services.enrollment.listMachineCredentials(c.req.param('id'))),
  )

  app.post('/api/v1/machines/:id/credentials/revoke', requireAdmin(), (c) => {
    const id = c.req.param('id')
    const count = services.enrollment.revokeMachineCredentials(id)
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'machine.credentials.revoked',
      { type: 'machine', id },
      { revoked: count },
    )
    services.bus.emit('machine.changed', { machineId: id })
    return c.json({ revoked: count })
  })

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

  // -----------------------------------------------------------------------
  // Machine management
  // -----------------------------------------------------------------------

  const machinePatchSchema = z.object({
    displayName: z.string().trim().min(1).max(60).optional(),
    category: z.enum(MACHINE_CATEGORIES).optional(),
    availabilityPolicy: z.enum(AVAILABILITY_POLICIES).optional(),
    provider: z.string().max(80).nullable().optional(),
    tags: z.array(z.string().trim().min(1).max(48)).max(30).optional(),
    notes: z.string().max(4000).nullable().optional(),
    unreachableAfterSeconds: z.number().int().min(10).max(600).optional(),
    offlineAfterSeconds: z.number().int().min(30).max(3600).optional(),
    incidentGraceSeconds: z.number().int().min(0).max(3600).optional(),
    maintenanceUntil: z.number().int().nullable().optional(),
    incidentsMuted: z.boolean().optional(),
    monitoringEnabled: z.boolean().optional(),
  })

  app.patch('/api/v1/machines/:id', requireAdmin(), async (c) => {
    const id = c.req.param('id')
    const patch = parseBody(machinePatchSchema, await c.req.json())
    const summary = services.machines.update(id, patch)
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'machine.updated',
      { type: 'machine', id },
      { fields: Object.keys(patch) },
    )
    return c.json(summary)
  })

  const managementSchema = z.object({
    enabled: z.boolean().optional(),
    host: z.string().trim().min(1).max(253).nullable().optional(),
    port: z.number().int().min(1).max(65535).optional(),
    username: z.string().trim().min(1).max(32).nullable().optional(),
    credentialRef: z.string().trim().min(1).max(60).nullable().optional(),
    network: z.enum(['tailscale', 'lan', 'public', 'custom']).nullable().optional(),
  })

  app.patch('/api/v1/machines/:id/management', requireAdmin(), requireFreshSession(), async (c) => {
    const id = c.req.param('id')
    const patch = parseBody(managementSchema, await c.req.json())
    return c.json(services.operations.updateManagement(id, patch, actorOf(c)))
  })

  app.get('/api/v1/operations', (c) => {
    const machineId = c.req.query('machineId')
    const limit = Math.min(Number(c.req.query('limit') ?? 100), 200)
    return c.json(services.operations.listJobs(machineId, limit))
  })

  app.get('/api/v1/operations/:id', requireAdmin(), (c) =>
    c.json(services.provisioning.getJob(c.req.param('id'))),
  )

  const actionSchema = z.object({
    actionId: z.string().min(1).max(80),
    params: z.record(z.string(), z.unknown()).default({}),
    confirm: z.string().max(80).nullable().optional(),
    idempotencyKey: z.string().min(8).max(60).nullable().optional(),
    deferredUntil: z.number().int().nullable().optional(),
  })

  app.post('/api/v1/machines/:id/actions', requireAdmin(), requireFreshSession(), async (c) => {
    const id = c.req.param('id')
    const body = parseBody(actionSchema, await c.req.json())
    const job = services.operations.createOperation({
      machineId: id,
      actionId: body.actionId,
      params: body.params,
      actor: actorOf(c),
      confirm: body.confirm,
      idempotencyKey: body.idempotencyKey,
      deferredUntil: body.deferredUntil,
    })
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'operation.create',
      { type: 'machine', id },
      { action: body.actionId, jobId: job.id },
    )
    return c.json(job)
  })

  const authorizationSchema = z.object({
    kind: z.enum(['service', 'container', 'backup']),
    target: z.string().trim().min(1).max(200),
  })

  app.post('/api/v1/machines/:id/authorizations', requireAdmin(), async (c) => {
    const body = parseBody(authorizationSchema, await c.req.json())
    return c.json(
      services.operations.addAuthorization({
        machineId: c.req.param('id'),
        kind: body.kind,
        target: body.target,
        actor: actorOf(c),
      }),
    )
  })

  app.delete('/api/v1/machines/:id/authorizations/:authorizationId', requireAdmin(), (c) => {
    services.operations.removeAuthorization(
      c.req.param('id'),
      c.req.param('authorizationId'),
      actorOf(c),
    )
    return c.json({ removed: true })
  })

  const wolSchema = z.object({
    macAddress: z.string().regex(/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i),
    broadcastAddress: z.string().min(7).max(45),
    network: z.string().min(1).max(32),
    relayMachineId: z.string().uuid().nullable(),
    verifyTimeoutSeconds: z.number().int().min(30).max(900).default(120),
    enabled: z.boolean().default(true),
  })

  app.put('/api/v1/machines/:id/wol', requireAdmin(), async (c) => {
    const body = parseBody(wolSchema, await c.req.json())
    return c.json(services.operations.saveWol(c.req.param('id'), body, actorOf(c)))
  })

  app.delete('/api/v1/machines/:id/wol', requireAdmin(), (c) => {
    services.operations.removeWol(c.req.param('id'), actorOf(c))
    return c.json({ removed: true })
  })

  app.post('/api/v1/machines/:id/approve', requireAdmin(), (c) => {
    const id = c.req.param('id')
    services.machines.approve(id)
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'machine.approved',
      { type: 'machine', id },
    )
    return c.json(services.machines.getSummary(id))
  })

  app.delete('/api/v1/machines/:id', requireAdmin(), requireFreshSession(), (c) => {
    const id = c.req.param('id')
    services.enrollment.revokeMachineCredentials(id)
    services.machines.remove(id)
    services.audit.log({ type: 'user', id: actorOf(c), ip: c.get('clientIp') }, 'machine.removed', {
      type: 'machine',
      id,
    })
    return c.json({ removed: true })
  })

  app.get('/api/v1/machines/:id/interfaces', (c) => {
    const detail = services.machines.detail(c.req.param('id'))
    return c.json(detail.interfaces)
  })

  // -----------------------------------------------------------------------
  // Incidents, alert rules
  // -----------------------------------------------------------------------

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

  // -----------------------------------------------------------------------
  // Notification destinations
  // -----------------------------------------------------------------------

  app.get('/api/v1/notifications', (c) => c.json(services.notifications.list()))

  const destinationSchema = z.object({
    name: z.string().trim().min(1).max(60),
    type: z.enum(['webhook', 'discord', 'telegram', 'smtp']),
    enabled: z.boolean().default(true),
    config: z.record(z.string(), z.unknown()),
  })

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

  const destinationUpdateSchema = destinationSchema.partial()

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

  app.post('/api/v1/notifications/:id/test', requireAdmin(), async (c) => {
    const result = await services.notifications.test(c.req.param('id'))
    return c.json(result)
  })

  // -----------------------------------------------------------------------
  // Synthetic monitors
  // -----------------------------------------------------------------------

  app.get('/api/v1/monitors', (c) => c.json(services.monitors.list()))

  const monitorSchema = z.object({
    name: z.string().trim().min(1).max(60),
    type: z.enum(['http', 'https', 'tcp', 'dns', 'tls']),
    target: z.string().trim().min(1).max(2048),
    machineId: z.string().nullable().optional(),
    intervalSeconds: z.number().int().min(10).max(3600).optional(),
    timeoutMs: z.number().int().min(1000).max(30_000).optional(),
    expectedStatus: z.number().int().min(100).max(599).nullable().optional(),
    expectedResult: z.string().max(512).nullable().optional(),
    failureThreshold: z.number().int().min(1).max(20).optional(),
    recoveryThreshold: z.number().int().min(1).max(20).optional(),
    maintenance: z.boolean().optional(),
    enabled: z.boolean().optional(),
    authorizedPrivate: z.boolean().optional(),
  })

  app.post('/api/v1/monitors', requireAdmin(), async (c) => {
    const body = parseBody(monitorSchema, await c.req.json())
    const monitor = await services.monitors.create(body)
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'monitor.created',
      { type: 'monitor', id: monitor.id },
      { type: monitor.type, target: monitor.target },
    )
    return c.json(monitor)
  })

  app.patch('/api/v1/monitors/:id', requireAdmin(), async (c) => {
    const body = parseBody(monitorSchema.partial(), await c.req.json())
    const monitor = services.monitors.update(c.req.param('id'), body)
    if (!monitor) throw new ApiError(404, 'not_found', 'Monitor not found')
    return c.json(monitor)
  })

  app.delete('/api/v1/monitors/:id', requireAdmin(), (c) => {
    services.monitors.remove(c.req.param('id'))
    return c.json({ removed: true })
  })

  app.get('/api/v1/monitors/:id/checks', (c) =>
    c.json(
      services.monitors.checks(
        c.req.param('id'),
        Math.min(Number(c.req.query('limit') ?? 100), 500),
      ),
    ),
  )

  app.post('/api/v1/monitors/:id/check', requireAdmin(), async (c) => {
    const check = await services.monitors.checkNow(c.req.param('id'))
    if (!check) throw new ApiError(404, 'not_found', 'Monitor not found')
    return c.json(check)
  })

  // -----------------------------------------------------------------------
  // Quotas
  // -----------------------------------------------------------------------

  app.get('/api/v1/quotas', (c) => c.json(services.quotas.list()))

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

  // -----------------------------------------------------------------------
  // Agent releases and tokens
  // -----------------------------------------------------------------------

  app.get('/api/v1/agent-releases', (c) => c.json(services.releases.list()))

  app.get('/api/v1/enrollment-tokens', requireAdmin(), (c) =>
    c.json(services.enrollment.listTokens()),
  )

  const tokenSchema = z.object({
    label: z.string().trim().min(1).max(60),
    ttlSeconds: z.number().int().min(60).max(86_400).default(3600),
    autoApprove: z.boolean().default(false),
    machineId: z.string().nullable().optional(),
    kind: z.enum(['enroll', 'recover']).default('enroll'),
  })

  app.post('/api/v1/enrollment-tokens', requireAdmin(), async (c) => {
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

  app.delete('/api/v1/enrollment-tokens/:id', requireAdmin(), (c) => {
    services.enrollment.revokeToken(c.req.param('id'))
    return c.json({ revoked: true })
  })

  // -----------------------------------------------------------------------
  // Provisioning (queue only; SSH runs in the isolated provisioner process)
  // -----------------------------------------------------------------------

  app.get('/api/v1/provisioning/options', requireAdmin(), (c) => {
    const known = services.machines.listSummaries()
    const allowed = services.provisioning.listAllowedHosts()
    const seen = new Set<string>()
    const hosts = allowed
      .filter((value) => !value.startsWith('*.'))
      .filter((value) => {
        const key = value.toLowerCase()
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      .map((value) => {
        const machine = known.find(
          (item) =>
            item.hostname.toLowerCase() === value.toLowerCase() ||
            item.tailscaleDnsName?.toLowerCase() === value.toLowerCase() ||
            item.ipAddresses.includes(value),
        )
        const kind =
          /^\d{1,3}(?:\.\d{1,3}){3}$/.test(value) || value.includes(':')
            ? 'ip'
            : value.toLowerCase().endsWith('.ts.net')
              ? 'tailscale'
              : 'hostname'
        return {
          value,
          label: machine ? `${machine.displayName} — ${value}` : value,
          kind,
        } as const
      })
    return c.json({
      enabled: services.config.provisioningEnabled,
      hosts,
      wildcards: allowed.filter((value) => value.startsWith('*.')),
      credentials: services.provisioning.listCredentialRefs(),
    })
  })

  app.get('/api/v1/provisioning/host-keys', requireAdmin(), (c) =>
    c.json(services.provisioning.listHostKeys()),
  )

  const scanSchema = z.object({
    host: z.string().trim().min(1).max(253),
    port: z.number().int().min(1).max(65_535),
  })

  app.post('/api/v1/provisioning/host-keys/scan', requireAdmin(), async (c) => {
    const body = parseBody(scanSchema, await c.req.json())
    return c.json(await services.provisioning.scanHost(body.host, body.port))
  })

  const approveKeySchema = z.object({
    host: z.string().trim().min(1).max(253),
    port: z.number().int().min(1).max(65_535),
    keyType: z.string().min(1).max(64),
  })

  app.post('/api/v1/provisioning/host-keys/approve', requireAdmin(), async (c) => {
    const body = parseBody(approveKeySchema, await c.req.json())
    services.provisioning.approveHostKey(body.host, body.port, body.keyType, actorOf(c))
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'provisioning.host_key.approved',
      { type: 'ssh_host_key', id: `${body.host}:${body.port}` },
      { keyType: body.keyType },
    )
    return c.json({ approved: true })
  })

  app.get('/api/v1/provisioning/jobs', requireAdmin(), (c) =>
    c.json(services.provisioning.listJobs(Math.min(Number(c.req.query('limit') ?? 50), 200))),
  )

  app.get('/api/v1/provisioning/jobs/:id', requireAdmin(), (c) =>
    c.json(services.provisioning.getJob(c.req.param('id'))),
  )

  const installSchema = z.object({
    displayName: z.string().trim().min(1).max(60),
    host: z.string().trim().min(1).max(253),
    port: z.number().int().min(1).max(65_535).default(22),
    username: z.string().trim().min(1).max(32),
    credentialRef: z.string().trim().min(1).max(60),
    hostKeyFingerprint: z.string().trim().min(1).max(128),
    provider: z.string().max(80).nullable().optional(),
    category: z.enum(MACHINE_CATEGORIES).optional(),
    availabilityPolicy: z.enum(AVAILABILITY_POLICIES).optional(),
    tags: z.array(z.string().max(48)).max(30).optional(),
    notes: z.string().max(4000).nullable().optional(),
  })

  app.post('/api/v1/provisioning/jobs', requireAdmin(), requireFreshSession(), async (c) => {
    const body = parseBody(installSchema, await c.req.json())
    const job = await services.provisioning.createInstallJob(body, actorOf(c))
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'provisioning.job.created',
      { type: 'provisioning_job', id: job.id },
      { host: body.host, port: body.port, username: body.username },
    )
    return c.json(job)
  })

  app.post('/api/v1/provisioning/jobs/:id/cancel', requireAdmin(), (c) => {
    const job = services.provisioning.cancelJob(c.req.param('id'))
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'provisioning.job.cancelled',
      { type: 'provisioning_job', id: job.id },
    )
    return c.json(job)
  })

  app.post(
    '/api/v1/machines/:id/agent-update',
    requireAdmin(),
    requireFreshSession(),
    async (c) => {
      const body = parseBody(
        z.object({
          releaseId: z.string().uuid(),
          action: z
            .enum(['agent.update', 'agent.reinstall', 'agent.rollback'])
            .default('agent.update'),
          force: z.boolean().default(false),
          previousReleaseId: z.string().uuid().nullable().optional(),
        }),
        await c.req.json(),
      )
      const job = await services.provisioning.createUpdateJob(
        c.req.param('id'),
        body.releaseId,
        actorOf(c),
        {
          action: body.action,
          force: body.force,
          previousReleaseId: body.previousReleaseId,
        },
      )
      services.audit.log(
        { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
        'agent.update.queued',
        { type: 'machine', id: c.req.param('id') },
        { releaseId: body.releaseId, jobId: job.id },
      )
      return c.json(job)
    },
  )

  // -----------------------------------------------------------------------
  // Fleet agent releases, rollouts and distributed latency
  // -----------------------------------------------------------------------

  app.get('/api/v1/agent-releases/fleet', (c) => c.json(services.releases.fleet()))

  app.post('/api/v1/agent-releases/preview', requireAdmin(), async (c) => {
    const body = parseBody(
      z.object({
        releaseId: z.string().uuid(),
        machineIds: z.array(z.string().uuid()).max(500).optional(),
      }),
      await c.req.json(),
    )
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

  const rolloutSchema = z.object({
    name: z.string().trim().min(1).max(60).optional(),
    releaseId: z.string().uuid(),
    machineIds: z.array(z.string().uuid()).min(1).max(500),
    canaryMachineId: z.string().uuid().nullable().optional(),
    stopOnFailure: z.boolean().default(true),
    deferOffline: z.boolean().default(false),
    deferredUntil: z.number().int().nullable().optional(),
  })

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

  const latencyTargetSchema = z.object({
    sourceMachineId: z.string().uuid(),
    targetMachineId: z.string().uuid(),
    transport: z.enum(['tailscale', 'lan', 'private', 'public']),
    method: z.enum(['icmp', 'tcp', 'tailscale']),
    address: z.string().trim().min(2).max(64),
    port: z.number().int().min(1).max(65535).nullable().optional(),
  })

  app.post('/api/v1/latency/targets', requireAdmin(), requireFreshSession(), async (c) => {
    const body = parseBody(latencyTargetSchema, await c.req.json())
    return c.json(services.latency.addTarget({ ...body, actor: actorOf(c) }))
  })

  app.patch('/api/v1/latency/targets/:id', requireAdmin(), async (c) => {
    const body = parseBody(z.object({ enabled: z.boolean() }), await c.req.json())
    return c.json(services.latency.setTargetEnabled(c.req.param('id'), body.enabled, actorOf(c)))
  })

  app.delete('/api/v1/latency/targets/:id', requireAdmin(), (c) => {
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

  app.post('/api/v1/latency/refresh', requireAdmin(), async (c) => {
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

  // -----------------------------------------------------------------------
  // Manual speedtests (agent -> monitoring server transfer path)
  // -----------------------------------------------------------------------

  app.get('/api/v1/machines/:id/speedtests', (c) => {
    const requested = Number(c.req.query('limit') ?? 20)
    return c.json(services.speedtests.recent(c.req.param('id'), requested))
  })

  app.post('/api/v1/machines/:id/speedtests/preview', requireAuth(), async (c) => {
    const id = c.req.param('id')
    const body = parseBody(speedtestStartSchema, await c.req.json().catch(() => ({})))
    return c.json(services.speedtests.preview(id, body))
  })

  app.post('/api/v1/machines/:id/speedtests', requireAdmin(), async (c) => {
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

  app.post('/api/v1/machines/:id/speedtests/:testId/cancel', requireAdmin(), async (c) => {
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
  })

  app.get('/api/v1/machines/:id/speedtest-defaults', requireAuth(), (c) => {
    const id = c.req.param('id')
    return c.json(services.speedtestSettings.machineDefaults(id))
  })

  app.patch('/api/v1/machines/:id/speedtest-defaults', requireAdmin(), async (c) => {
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
  })

  // -----------------------------------------------------------------------
  // External speedtest server registry
  // -----------------------------------------------------------------------

  app.get('/api/v1/speedtest/servers', requireAuth(), (c) =>
    c.json(services.speedtestSettings.listServers()),
  )

  app.post('/api/v1/speedtest/servers', requireAdmin(), async (c) => {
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

  app.post('/api/v1/speedtest/servers/restore-builtins', requireAdmin(), (c) => {
    const result = services.speedtestSettings.restoreBuiltins()
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'speedtest.registry.restored',
      { type: 'speedtest_registry', id: 'builtins' },
      result,
    )
    return c.json(result)
  })

  app.post('/api/v1/speedtest/servers/reset', requireAdmin(), async (c) => {
    const body = await c.req.json().catch(() => ({}))
    if (body?.confirm !== 'RESET') {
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

  app.patch('/api/v1/speedtest/servers/reorder', requireAdmin(), async (c) => {
    const body = parseBody(
      z.object({ ids: z.array(z.string().trim().min(1).max(64)).min(1).max(500) }).strict(),
      await c.req.json().catch(() => ({})),
    )
    return c.json(services.speedtestSettings.reorder(body.ids))
  })

  app.get('/api/v1/speedtest/servers/:serverId', requireAuth(), (c) =>
    c.json(services.speedtestSettings.server(c.req.param('serverId'))),
  )

  app.patch('/api/v1/speedtest/servers/:serverId/enabled', requireAdmin(), async (c) => {
    const body = parseBody(
      z.object({ enabled: z.boolean() }).strict(),
      await c.req.json().catch(() => ({})),
    )
    const server = services.speedtestSettings.setEnabled(c.req.param('serverId'), body.enabled)
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'speedtest.server.enabled',
      { type: 'speedtest_server', id: server.id },
      { enabled: server.enabled },
    )
    return c.json(server)
  })

  app.patch('/api/v1/speedtest/servers/:serverId', requireAdmin(), async (c) => {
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
  })

  app.delete('/api/v1/speedtest/servers/:serverId', requireAdmin(), (c) => {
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

  app.post('/api/v1/speedtest/servers/:serverId/duplicate', requireAdmin(), (c) => {
    const server = services.speedtestSettings.duplicateServer(c.req.param('serverId'))
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'speedtest.server.duplicated',
      { type: 'speedtest_server', id: server.id },
      { source: c.req.param('serverId') },
    )
    return c.json(server, 201)
  })

  app.get('/api/v1/speedtest/servers/:serverId/results', requireAuth(), (c) => {
    const limit = Number(c.req.query('limit') ?? 10)
    return c.json(services.speedtests.recentForServer(c.req.param('serverId'), limit))
  })

  app.post('/api/v1/speedtest/servers/:serverId/probe', requireAdmin(), async (c) => {
    const body = parseBody(
      z.object({ machineId: z.string().uuid() }).strict(),
      await c.req.json().catch(() => ({})),
    )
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
  })

  app.get('/api/v1/speedtest/servers/:serverId/probes', requireAuth(), (c) => {
    const limit = Number(c.req.query('limit') ?? 5)
    return c.json(services.speedtests.probeResults(c.req.param('serverId'), limit))
  })

  // -----------------------------------------------------------------------
  // Settings, retention, backups, audit
  // -----------------------------------------------------------------------

  app.get('/api/v1/settings', (c) => c.json(getSettings(services.db)))

  const sectionSchemas: Record<keyof AppSettingsDTO, z.ZodType<unknown>> = {
    general: z
      .object({
        instanceName: z.string().min(1).max(60),
        publicUrl: z.string().url(),
        defaultTimezone: z.string().min(1).max(64),
        dashboardPublic: z.boolean(),
      })
      .partial(),
    monitoring: z
      .object({
        unreachableAfterSeconds: z.number().int().min(10).max(600),
        offlineAfterSeconds: z.number().int().min(30).max(3600),
        incidentGraceSeconds: z.number().int().min(0).max(3600),
        agentOutdatedAfterDays: z.number().int().min(1).max(3650),
        simulatorEnabled: z.boolean(),
      })
      .partial(),
    retention: z
      .object({
        rawHours: z.number().int().min(1).max(720),
        oneMinuteDays: z.number().int().min(1).max(3650),
        fifteenMinuteDays: z.number().int().min(1).max(3650),
        hourlyDays: z.number().int().min(1).max(3650),
        availabilityEventDays: z.number().int().min(1).max(3650),
        monitorCheckDays: z.number().int().min(1).max(3650),
      })
      .partial(),
    authentication: z
      .object({
        twoFactorRequiredForAdmins: z.boolean(),
        sessionExpiryDays: z.number().int().min(1).max(365),
      })
      .partial(),
    speedtest: z
      .object({
        provider: z.enum(SPEEDTEST_PROVIDER_TYPES),
        transport: z.enum(SPEEDTEST_TRANSPORTS),
        serverSelection: z.enum(SPEEDTEST_SERVER_SELECTION_STRATEGIES),
        preferredServerId: z.string().trim().max(64).nullable(),
        preferredRegion: z.string().trim().max(60),
        direction: z.enum(SPEEDTEST_DIRECTION_MODES),
        downloadDurationSeconds: z.number().int().min(1).max(60),
        uploadDurationSeconds: z.number().int().min(1).max(60),
        warmupSeconds: z.number().int().min(0).max(60),
        streams: z.number().int().min(1).max(256),
        reportingIntervalMs: z.number().int().min(100).max(5000),
        ipVersion: z.enum(SPEEDTEST_IP_VERSIONS),
        interfaceName: z.string().trim().max(64).nullable(),
        connectionTimeoutMs: z.number().int().min(500).max(30000),
        retry: z
          .object({
            onBusy: z.boolean(),
            onRefused: z.boolean(),
            onTimeout: z.boolean(),
            portStrategy: z.enum(SPEEDTEST_PORT_STRATEGIES),
            maxPortAttempts: z.number().int().min(1).max(50),
            minRetryDelayMs: z.number().int().min(0).max(10000),
            maxRetryDelayMs: z.number().int().min(0).max(10000),
          })
          .partial(),
        serverFallbackEnabled: z.boolean(),
        maxServersAttempted: z.number().int().min(1).max(20),
        selectionDeadlineMs: z.number().int().min(1000).max(180000),
        manualServerFallback: z.boolean(),
        maxDurationSeconds: z.number().int().min(1).max(60),
        maxStreams: z.number().int().min(1).max(256),
        maxAggregateBitrateMbps: z.number().int().min(1).max(1_000_000).nullable(),
        maxEstimatedTrafficBytes: z
          .number()
          .int()
          .min(1)
          .max(10 ** 15),
        dailyTrafficBudgetBytes: z
          .number()
          .int()
          .min(1)
          .max(10 ** 15)
          .nullable(),
        maxConcurrentTests: z.number().int().min(1).max(50),
        minCooldownSeconds: z.number().int().min(0).max(86400),
        highBandwidthThresholdBytes: z
          .number()
          .int()
          .min(0)
          .max(10 ** 15),
        maxExpandedPorts: z.number().int().min(1).max(1024),
        allowCustomTargets: z.boolean(),
        allowPrivateTargets: z.boolean(),
        trustedPrivateCidrs: z.array(z.string().trim().min(1).max(64)).max(100),
      })
      .partial(),
  }

  app.patch('/api/v1/settings/:section', requireAdmin(), async (c) => {
    const section = c.req.param('section') as keyof AppSettingsDTO
    if (!(section in sectionSchemas))
      throw new ApiError(404, 'not_found', 'Unknown settings section')
    const patch = parseBody(sectionSchemas[section], await c.req.json()) as Record<string, unknown>
    const current = getSettings(services.db)[section]
    const merged = { ...current, ...patch }
    if (section === 'general') {
      saveSettingsSection(services.db, 'general', merged as AppSettingsDTO['general'], actorOf(c))
    } else if (section === 'monitoring') {
      saveSettingsSection(
        services.db,
        'monitoring',
        merged as AppSettingsDTO['monitoring'],
        actorOf(c),
      )
    } else if (section === 'retention') {
      saveSettingsSection(
        services.db,
        'retention',
        merged as AppSettingsDTO['retention'],
        actorOf(c),
      )
    } else if (section === 'speedtest') {
      services.speedtestSettings.saveGlobal(patch as Partial<SpeedtestSettingsDTO>, actorOf(c))
    } else {
      saveSettingsSection(
        services.db,
        'authentication',
        merged as AppSettingsDTO['authentication'],
        actorOf(c),
      )
    }
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'settings.updated',
      { type: 'settings', id: section },
      { fields: Object.keys(patch) },
    )
    return c.json(getSettings(services.db)[section])
  })

  app.get('/api/v1/backups', (c) => c.json(services.backups.list()))
  app.post('/api/v1/backups', requireAdmin(), requireFreshSession(), async (c) => {
    const backup = await services.backups.create('manual')
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      'backup.created',
      { type: 'backup', id: backup.id },
      { sizeBytes: backup.sizeBytes, status: backup.status },
    )
    return c.json(backup)
  })

  app.get('/api/v1/audit', requireAdmin(), (c) =>
    c.json(
      services.audit.list(
        Math.min(Number(c.req.query('limit') ?? 100), 500),
        c.req.query('before') ? Number(c.req.query('before')) : undefined,
        c.req.query('action') ?? undefined,
      ),
    ),
  )

  app.get('/api/v1/system/storage', requireAdmin(), (c) =>
    c.json(services.retention.storageStats()),
  )

  // Dashboard WebSocket sessions are authenticated by the server upgrade path.
  app.get('/ws/dashboard', (c) =>
    c.json({ error: { code: 'upgrade_required', message: 'WebSocket upgrade required' } }, 426),
  )

  // -----------------------------------------------------------------------
  // Static frontend
  // -----------------------------------------------------------------------

  app.get('*', async (c) => {
    if (c.req.path.startsWith('/api/') || c.req.path.startsWith('/ws/')) {
      return c.json({ error: { code: 'not_found', message: 'Route not found' } }, 404)
    }
    const requested = c.req.path === '/' ? '/index.html' : c.req.path
    const candidate = path.resolve(config.staticDir, `.${requested}`)
    if (!candidate.startsWith(path.resolve(config.staticDir))) {
      return c.text('Not found', 404)
    }
    const file = Bun.file(candidate)
    if (await file.exists()) {
      const headers: Record<string, string> = {}
      if (candidate.includes(`${path.sep}assets${path.sep}`)) {
        headers['cache-control'] = 'public, max-age=31536000, immutable'
      } else {
        headers['cache-control'] = 'no-cache'
      }
      return new Response(file, { headers })
    }
    const index = Bun.file(path.join(config.staticDir, 'index.html'))
    if (await index.exists()) {
      return new Response(index, { headers: { 'cache-control': 'no-cache' } })
    }
    return c.text('Frontend build not found. Run bun run build:web.', 503)
  })

  app.onError((error, c) => {
    if (error instanceof ApiError) {
      return c.json({ error: { code: error.code, message: error.message } }, error.status)
    }
    if (error instanceof Error && error.name === 'EnrollmentError') {
      const known = error as Error & { code: string; status: number }
      return c.json({ error: { code: known.code, message: error.message } }, known.status as never)
    }
    if (
      error instanceof Error &&
      (error.name === 'ProvisioningError' ||
        error.name === 'OperationsError' ||
        error.name === 'LatencyError' ||
        error.name === 'SpeedtestError' ||
        error.name === 'RolloutError')
    ) {
      const known = error as Error & { code: string; status: number }
      return c.json({ error: { code: known.code, message: error.message } }, known.status as never)
    }
    if (error instanceof Error && error.name === 'MachineNotFoundError') {
      return c.json({ error: { code: 'machine_not_found', message: error.message } }, 404)
    }
    logger.error('http.unhandled_error', {
      path: c.req.path,
      method: c.req.method,
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : null,
    })
    return c.json({ error: { code: 'internal_error', message: 'Internal server error' } }, 500)
  })

  return app
}

export async function getDashboardSession(auth: Auth, request: Request) {
  try {
    return await auth.api.getSession({ headers: request.headers })
  } catch {
    return null
  }
}

export function installScript(base: string, agentServer: string, token: string): string {
  const quotedBase = shellQuote(base)
  const quotedToken = shellQuote(token)
  const service = `[Unit]
Description=Infrastructure Monitoring Agent
Documentation=${base}/docs/agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=monitoring-agent
Group=monitoring-agent
ExecStart=/usr/local/bin/monitoring-agent --config /etc/monitoring-agent/agent.json
Restart=always
RestartSec=5s
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true
ReadWritePaths=/var/lib/monitoring-agent /etc/monitoring-agent
CapabilityBoundingSet=
AmbientCapabilities=
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK
MemoryMax=256M
TasksMax=64
TimeoutStopSec=20s

[Install]
WantedBy=multi-user.target
`
  return `#!/bin/sh
set -eu
umask 077
BASE=${quotedBase}
TOKEN=${quotedToken}
if [ "$(id -u)" -ne 0 ]; then
  echo "This installer must run as root (use sudo)." >&2
  exit 1
fi
case "$(uname -m)" in
  x86_64|amd64) ARCH=amd64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  *) echo "Unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac
if ! command -v systemctl >/dev/null 2>&1; then
  echo "systemd is required." >&2
  exit 1
fi
TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
echo "Downloading monitoring agent ($ARCH)..."
curl -fsSL "$BASE/api/v1/agents/download?token=$TOKEN&arch=$ARCH" -o "$TMP"
EXPECTED="$(curl -fsSI "$BASE/api/v1/agents/download?token=$TOKEN&arch=$ARCH" | tr -d '\\r' | awk -F': ' 'tolower($1)=="x-checksum-sha256" {print $2}')"
if [ -z "$EXPECTED" ] || [ "$(sha256sum "$TMP" | awk '{print $1}')" != "$EXPECTED" ]; then
  echo "Agent checksum verification failed." >&2
  exit 1
fi
if ! id monitoring-agent >/dev/null 2>&1; then
  useradd --system --home-dir /var/lib/monitoring-agent --shell /usr/sbin/nologin monitoring-agent
fi
install -d -o monitoring-agent -g monitoring-agent -m 0750 /var/lib/monitoring-agent
install -d -o monitoring-agent -g monitoring-agent -m 0700 /etc/monitoring-agent
install -m 0755 "$TMP" /usr/local/bin/monitoring-agent
cat > /etc/monitoring-agent/agent.json <<'AGENT_CONFIG'
${JSON.stringify(
  {
    serverUrl: agentServer,
    enrollmentToken: token,
    dataDir: '/var/lib/monitoring-agent',
    dockerEnabled: false,
    updatesEnabled: true,
  },
  null,
  2,
)}
AGENT_CONFIG
chown monitoring-agent:monitoring-agent /etc/monitoring-agent/agent.json
chmod 0600 /etc/monitoring-agent/agent.json
cat > /etc/systemd/system/monitoring-agent.service <<'UNIT'
${service}UNIT
systemctl daemon-reload
systemctl enable --now monitoring-agent
echo "Monitoring agent installed. Verify the machine appears in the dashboard."
`
}
