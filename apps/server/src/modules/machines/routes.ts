import {
  diskIoSamples,
  filesystemSamples,
  networkInterfaceSamples,
  processSamples,
  processStates,
  telemetrySnapshots,
} from '@monitoring/database'
import { resolutionForRange } from '@monitoring/shared'
import { and, asc, desc, eq, gte, lte } from 'drizzle-orm'
import type { Hono } from 'hono'
import { requireAdmin } from '../../auth/middleware.ts'
import type { AppEnv } from '../../auth/types.ts'
import { ApiError } from '../../http/errors.ts'
import { actorOf, normalizedArch } from '../../http/identity.ts'
import type { AppDependencies } from '../../http/types.ts'

export function registerMachineRoutes(app: Hono<AppEnv>, deps: AppDependencies): void {
  const { services } = deps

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

  app.get('/api/v1/machines/:id/interfaces', (c) => {
    const detail = services.machines.detail(c.req.param('id'))
    return c.json(detail.interfaces)
  })
}
