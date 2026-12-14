import type { AppDatabase } from '@monitoring/database'
import {
  availabilityEvents,
  machines,
  networkUsageDaily,
  networkUsageHourly,
  telemetryRollups,
  telemetrySnapshots,
} from '@monitoring/database'
import type {
  ChartPoint,
  MachineSparklinePoint,
  MachineSummary,
  NetworkUsagePoint,
  OverviewDTO,
  TelemetryHistoryDTO,
} from '@monitoring/protocol'
import type { Resolution } from '@monitoring/shared'
import { bucketStart, resolutionSeconds } from '@monitoring/shared'
import { and, asc, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm'
import type { IncidentService } from './incidents.ts'
import type { MachineService } from './machines.ts'

const SPARKLINE_WINDOW_MS = 5 * 60_000
const SPARKLINE_MAX_POINTS = 600

export class AnalyticsService {
  constructor(
    private readonly db: AppDatabase,
    private readonly machines: MachineService,
    private readonly incidents: IncidentService,
  ) {}

  /**
   * Latest persisted samples per machine over the card sparkline window. The window is based on
   * time rather than a fixed point count so faster collection intervals still fill the 5-minute
   * chart instead of compressing into a short segment.
   */
  recentSparklines(
    machineIds: string[],
    maxPoints = SPARKLINE_MAX_POINTS,
  ): Map<string, MachineSparklinePoint[]> {
    const output = new Map<string, MachineSparklinePoint[]>()
    for (const machineId of machineIds) {
      const latest = this.db
        .select({ observedAt: telemetrySnapshots.observedAt })
        .from(telemetrySnapshots)
        .where(eq(telemetrySnapshots.machineId, machineId))
        .orderBy(desc(telemetrySnapshots.observedAt))
        .limit(1)
        .get()
      if (!latest) {
        output.set(machineId, [])
        continue
      }
      const rows = this.db
        .select({
          observedAt: telemetrySnapshots.observedAt,
          cpuPct: telemetrySnapshots.cpuPct,
          memoryUsedBytes: telemetrySnapshots.memoryUsedBytes,
          memoryTotalBytes: telemetrySnapshots.memoryTotalBytes,
          netRxBps: telemetrySnapshots.netRxBps,
          netTxBps: telemetrySnapshots.netTxBps,
        })
        .from(telemetrySnapshots)
        .where(
          and(
            eq(telemetrySnapshots.machineId, machineId),
            gte(telemetrySnapshots.observedAt, latest.observedAt - SPARKLINE_WINDOW_MS),
          ),
        )
        .orderBy(desc(telemetrySnapshots.observedAt))
        .limit(maxPoints)
        .all()
        .reverse()
      output.set(
        machineId,
        rows.map((row) => ({
          t: row.observedAt,
          cpu: row.cpuPct,
          memory:
            row.memoryTotalBytes > 0 ? (row.memoryUsedBytes / row.memoryTotalBytes) * 100 : null,
          netRx: row.netRxBps,
          netTx: row.netTxBps,
        })),
      )
    }
    return output
  }

  withSparklines(summaries: MachineSummary[]): MachineSummary[] {
    if (summaries.length === 0) return summaries
    const sparklines = this.recentSparklines(summaries.map((machine) => machine.id))
    return summaries.map((machine) => ({
      ...machine,
      sparkline: sparklines.get(machine.id) ?? [],
    }))
  }

  overview(): OverviewDTO {
    const summaries = this.withSparklines(this.machines.listSummaries())
    const rows = this.machines.listRows()
    const rowById = new Map(rows.map((row) => [row.id, row]))
    const count = (status: string) =>
      summaries.filter((machine) => machine.status === status).length
    const online = summaries.filter(
      (machine) => machine.status === 'online' || machine.status === 'degraded',
    )
    let totalCores = 0
    let onlineCores = 0
    let usedCores = 0
    let totalMemory = 0
    let onlineMemory = 0
    let memoryUsed = 0
    let storageTotal = 0
    let storageUsed = 0
    for (const machine of summaries) {
      const row = rowById.get(machine.id)
      const cores = row?.cpuCores ?? 0
      totalCores += cores
      totalMemory += machine.memoryTotalBytes ?? 0
      storageTotal += machine.storageTotalBytes ?? 0
      storageUsed += machine.storageUsedBytes ?? 0
      if (machine.status === 'online' || machine.status === 'degraded') {
        onlineCores += cores
        usedCores += ((machine.cpuPct ?? 0) / 100) * cores
        onlineMemory += machine.memoryTotalBytes ?? 0
        memoryUsed += machine.memoryUsedBytes ?? 0
      }
    }
    const monthStart = currentMonthStart()
    const usage = this.db
      .select({
        rx: sql<number>`coalesce(sum(${networkUsageDaily.rxBytes}), 0)`,
        tx: sql<number>`coalesce(sum(${networkUsageDaily.txBytes}), 0)`,
        incomplete: sql<number>`sum(case when ${networkUsageDaily.incomplete} = 1 then 1 else 0 end)`,
      })
      .from(networkUsageDaily)
      .where(gte(networkUsageDaily.dayStart, monthStart))
      .get()
    const activeIncidents = this.incidents.active()
    const recentEvents = this.db
      .select()
      .from(availabilityEvents)
      .orderBy(desc(availabilityEvents.at))
      .limit(25)
      .all()
      .map((event) => this.machines.eventDto(event))
    return {
      serverTime: Date.now(),
      counts: {
        total: summaries.length,
        online: count('online'),
        degraded: count('degraded'),
        unreachable: count('unreachable'),
        offline: count('offline'),
        maintenance: count('maintenance'),
        pending: count('pending'),
        disabled: count('disabled'),
        expectedOffline: summaries.filter((machine) => machine.expectedOffline).length,
        unexpectedOffline: summaries.filter(
          (machine) =>
            (machine.status === 'offline' || machine.status === 'unreachable') &&
            !machine.expectedOffline,
        ).length,
      },
      incidents: {
        active: activeIncidents.length,
        critical: activeIncidents.filter((incident) => incident.severity === 'critical').length,
        warning: activeIncidents.filter((incident) => incident.severity === 'warning').length,
      },
      capacity: {
        onlineCpuCores: round(onlineCores),
        totalCpuCores: totalCores,
        cpuUsagePct: onlineCores > 0 ? round((usedCores / onlineCores) * 100) : null,
        onlineMemoryBytes: onlineMemory,
        totalMemoryBytes: totalMemory,
        memoryUsedBytes: onlineMemory > 0 ? memoryUsed : null,
        memoryUsagePct: onlineMemory > 0 ? round((memoryUsed / onlineMemory) * 100) : null,
        storageTotalBytes: storageTotal,
        storageUsedBytes: storageUsed,
        storageUsagePct: storageTotal > 0 ? round((storageUsed / storageTotal) * 100) : null,
      },
      network: {
        rxBps: online.reduce((sum, machine) => sum + (machine.netRxBps ?? 0), 0),
        txBps: online.reduce((sum, machine) => sum + (machine.netTxBps ?? 0), 0),
        monthRxBytes: Number(usage?.rx ?? 0),
        monthTxBytes: Number(usage?.tx ?? 0),
        incompleteMachines: Number(usage?.incomplete ?? 0),
      },
      recentEvents,
      machines: summaries,
      incidentsList: activeIncidents,
    }
  }

  history(
    machineId: string,
    from: number,
    to: number,
    resolution: Resolution,
  ): TelemetryHistoryDTO {
    if (resolution === '5s') {
      const rows = this.db
        .select()
        .from(telemetrySnapshots)
        .where(
          and(
            eq(telemetrySnapshots.machineId, machineId),
            gte(telemetrySnapshots.observedAt, from),
            lte(telemetrySnapshots.observedAt, to),
          ),
        )
        .orderBy(asc(telemetrySnapshots.observedAt))
        .limit(4000)
        .all()
      const byBucket = new Map<number, (typeof rows)[number]>()
      for (const row of rows) byBucket.set(bucketStart(row.observedAt, 5), row)
      const timeline = historyTimeline([...byBucket.keys()], 5_000)
      const memoryPct = (row: (typeof rows)[number]) =>
        row.memoryTotalBytes > 0 ? (row.memoryUsedBytes / row.memoryTotalBytes) * 100 : 0
      return {
        machineId,
        resolution,
        from,
        to,
        cpu: mapHistory(timeline, byBucket, (row, bucket) =>
          point(bucket, row.cpuPct, row.cpuPct, row.cpuPct, row.cpuPct, 1),
        ),
        memory: mapHistory(timeline, byBucket, (row, bucket) => {
          const value = memoryPct(row)
          return point(bucket, value, value, value, value, 1)
        }),
        storage: mapHistory(timeline, byBucket, (row, bucket) =>
          point(bucket, row.storagePct, row.storagePct, row.storagePct, row.storagePct, 1),
        ),
        diskRead: mapHistory(timeline, byBucket, (row, bucket) =>
          point(bucket, row.diskReadBps, row.diskReadBps, row.diskReadBps, row.diskReadBps, 1),
        ),
        diskWrite: mapHistory(timeline, byBucket, (row, bucket) =>
          point(bucket, row.diskWriteBps, row.diskWriteBps, row.diskWriteBps, row.diskWriteBps, 1),
        ),
        netRx: mapHistory(timeline, byBucket, (row, bucket) =>
          point(bucket, row.netRxBps, row.netRxBps, row.netRxBps, row.netRxBps, 1),
        ),
        netTx: mapHistory(timeline, byBucket, (row, bucket) =>
          point(bucket, row.netTxBps, row.netTxBps, row.netTxBps, row.netTxBps, 1),
        ),
        temperature: mapHistory(timeline, byBucket, (row, bucket) =>
          point(
            bucket,
            row.temperatureMaxC,
            row.temperatureMaxC,
            row.temperatureMaxC,
            row.temperatureMaxC,
            1,
          ),
        ),
      }
    }
    const rows = this.db
      .select()
      .from(telemetryRollups)
      .where(
        and(
          eq(telemetryRollups.machineId, machineId),
          eq(telemetryRollups.resolution, resolution),
          gte(telemetryRollups.bucketStart, from),
          lte(telemetryRollups.bucketStart, to),
        ),
      )
      .orderBy(asc(telemetryRollups.bucketStart))
      .limit(4000)
      .all()
    const byBucket = new Map<number, (typeof rows)[number]>()
    for (const row of rows) byBucket.set(row.bucketStart, row)
    const timeline = historyTimeline([...byBucket.keys()], resolutionSeconds(resolution) * 1000)
    return {
      machineId,
      resolution,
      from,
      to,
      cpu: mapHistory(timeline, byBucket, (row, bucket) =>
        point(bucket, row.cpuMin, row.cpuMax, row.cpuAvg, row.cpuLast, row.sampleCount),
      ),
      memory: mapHistory(timeline, byBucket, (row, bucket) =>
        point(bucket, row.memoryMin, row.memoryMax, row.memoryAvg, row.memoryLast, row.sampleCount),
      ),
      storage: mapHistory(timeline, byBucket, (row, bucket) =>
        point(
          bucket,
          row.storageAvg,
          row.storageMax,
          row.storageAvg,
          row.storageAvg,
          row.sampleCount,
        ),
      ),
      diskRead: mapHistory(timeline, byBucket, (row, bucket) =>
        point(
          bucket,
          row.diskReadAvg,
          row.diskReadAvg,
          row.diskReadAvg,
          row.diskReadAvg,
          row.sampleCount,
        ),
      ),
      diskWrite: mapHistory(timeline, byBucket, (row, bucket) =>
        point(
          bucket,
          row.diskWriteAvg,
          row.diskWriteAvg,
          row.diskWriteAvg,
          row.diskWriteAvg,
          row.sampleCount,
        ),
      ),
      netRx: mapHistory(timeline, byBucket, (row, bucket) =>
        point(bucket, row.netRxAvg, row.netRxMax, row.netRxAvg, row.netRxAvg, row.sampleCount),
      ),
      netTx: mapHistory(timeline, byBucket, (row, bucket) =>
        point(bucket, row.netTxAvg, row.netTxMax, row.netTxAvg, row.netTxAvg, row.sampleCount),
      ),
      temperature: mapHistory(timeline, byBucket, (row, bucket) =>
        point(
          bucket,
          row.temperatureAvg,
          row.temperatureMax,
          row.temperatureAvg,
          row.temperatureAvg,
          row.sampleCount,
        ),
      ),
    }
  }

  networkUsage(options: {
    machineId?: string
    from: number
    to: number
    hourly: boolean
  }): NetworkUsagePoint[] {
    if (options.hourly) {
      const rows = this.db
        .select()
        .from(networkUsageHourly)
        .where(
          and(
            options.machineId ? eq(networkUsageHourly.machineId, options.machineId) : undefined,
            gte(networkUsageHourly.bucketStart, options.from),
            lte(networkUsageHourly.bucketStart, options.to),
          ),
        )
        .orderBy(asc(networkUsageHourly.bucketStart))
        .all()
      return groupUsage(
        rows.map((row) => ({
          bucket: row.bucketStart,
          interface: row.interface,
          rxBytes: row.rxBytes,
          txBytes: row.txBytes,
          coverageMs: row.coverageMs,
          complete: !row.incomplete,
        })),
      )
    }
    const rows = this.db
      .select()
      .from(networkUsageDaily)
      .where(
        and(
          options.machineId ? eq(networkUsageDaily.machineId, options.machineId) : undefined,
          gte(networkUsageDaily.dayStart, options.from),
          lte(networkUsageDaily.dayStart, options.to),
        ),
      )
      .orderBy(asc(networkUsageDaily.dayStart))
      .all()
    return groupUsage(
      rows.map((row) => ({
        bucket: row.dayStart,
        interface: row.interface,
        rxBytes: row.rxBytes,
        txBytes: row.txBytes,
        coverageMs: row.coverageMs,
        complete: !row.incomplete,
      })),
    )
  }

  machinesWithoutRecentSamples(ids: string[], since: number): string[] {
    if (ids.length === 0) return []
    const rows = this.db
      .selectDistinct({ machineId: telemetrySnapshots.machineId })
      .from(telemetrySnapshots)
      .where(
        and(inArray(telemetrySnapshots.machineId, ids), gte(telemetrySnapshots.receivedAt, since)),
      )
      .all()
    const seen = new Set(rows.map((row) => row.machineId))
    return ids.filter((id) => !seen.has(id))
  }

  machineNames(ids: string[]): Map<string, string> {
    if (ids.length === 0) return new Map()
    const rows = this.db
      .select({ id: machines.id, displayName: machines.displayName })
      .from(machines)
      .where(inArray(machines.id, ids))
      .all()
    return new Map(rows.map((row) => [row.id, row.displayName]))
  }
}

function point(
  t: number,
  min: number | null,
  max: number | null,
  avg: number | null,
  last: number | null,
  count: number,
): ChartPoint {
  return { t, min, max, avg, last, count }
}

const GAP_BUCKET_RUN = 3

/**
 * Keep the normal sampling grid, but make long missing runs explicit. Short gaps (one or two
 * buckets) stay connected so ordinary collection jitter is not rendered as an outage.
 */
function historyTimeline(presentBuckets: number[], stepMs: number): number[] {
  const present = [...new Set(presentBuckets)].sort((a, b) => a - b)
  if (present.length === 0 || stepMs <= 0) return []
  const timeline: number[] = [present[0] as number]
  let previous = present[0] as number
  for (let index = 1; index < present.length; index += 1) {
    const bucket = present[index] as number
    const missing = Math.max(0, Math.round((bucket - previous) / stepMs) - 1)
    if (missing >= GAP_BUCKET_RUN) {
      for (let offset = 1; offset <= missing; offset += 1) {
        timeline.push(previous + offset * stepMs)
      }
    }
    timeline.push(bucket)
    previous = bucket
  }
  return timeline
}

function mapHistory<Row>(
  timeline: number[],
  byBucket: Map<number, Row>,
  mapper: (row: Row, bucket: number) => ChartPoint,
): ChartPoint[] {
  return timeline.map((bucket) => {
    const row = byBucket.get(bucket)
    return row ? mapper(row, bucket) : point(bucket, null, null, null, null, 0)
  })
}

function round(value: number): number {
  return Math.round(value * 100) / 100
}

function currentMonthStart(): number {
  const now = new Date()
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)
}

function groupUsage(
  rows: Array<{
    bucket: number
    interface: string
    rxBytes: number
    txBytes: number
    coverageMs: number
    complete: boolean
  }>,
): NetworkUsagePoint[] {
  const buckets = new Map<number, NetworkUsagePoint>()
  for (const row of rows) {
    const existing = buckets.get(row.bucket) ?? {
      bucketStart: row.bucket,
      rxBytes: 0,
      txBytes: 0,
      coverageMs: 0,
      complete: true,
      interfaces: [],
    }
    existing.rxBytes += row.rxBytes
    existing.txBytes += row.txBytes
    existing.coverageMs = Math.max(existing.coverageMs, row.coverageMs)
    existing.complete = existing.complete && row.complete
    const iface = existing.interfaces.find((entry) => entry.name === row.interface)
    if (iface) {
      iface.rxBytes += row.rxBytes
      iface.txBytes += row.txBytes
    } else {
      existing.interfaces.push({ name: row.interface, rxBytes: row.rxBytes, txBytes: row.txBytes })
    }
    buckets.set(row.bucket, existing)
  }
  return [...buckets.values()].sort((a, b) => a.bucketStart - b.bucketStart)
}
