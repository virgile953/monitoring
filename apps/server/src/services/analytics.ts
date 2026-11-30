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
import { and, asc, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm'
import type { IncidentService } from './incidents.ts'
import type { MachineService } from './machines.ts'

export class AnalyticsService {
  constructor(
    private readonly db: AppDatabase,
    private readonly machines: MachineService,
    private readonly incidents: IncidentService,
  ) {}

  /**
   * Latest persisted samples per machine. These make card sparklines useful immediately after a
   * page load, without waiting for the live WebSocket buffer to fill.
   */
  recentSparklines(machineIds: string[], limit = 60): Map<string, MachineSparklinePoint[]> {
    const output = new Map<string, MachineSparklinePoint[]>()
    for (const machineId of machineIds) {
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
        .where(eq(telemetrySnapshots.machineId, machineId))
        .orderBy(desc(telemetrySnapshots.observedAt))
        .limit(limit)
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
      return {
        machineId,
        resolution,
        from,
        to,
        cpu: rows.map((row) =>
          point(row.observedAt, row.cpuPct, row.cpuPct, row.cpuPct, row.cpuPct, 1),
        ),
        memory: rows.map((row) =>
          point(
            row.observedAt,
            row.memoryTotalBytes > 0 ? (row.memoryUsedBytes / row.memoryTotalBytes) * 100 : 0,
            row.memoryTotalBytes > 0 ? (row.memoryUsedBytes / row.memoryTotalBytes) * 100 : 0,
            row.memoryTotalBytes > 0 ? (row.memoryUsedBytes / row.memoryTotalBytes) * 100 : 0,
            row.memoryTotalBytes > 0 ? (row.memoryUsedBytes / row.memoryTotalBytes) * 100 : 0,
            1,
          ),
        ),
        storage: rows.map((row) =>
          point(row.observedAt, row.storagePct, row.storagePct, row.storagePct, row.storagePct, 1),
        ),
        diskRead: rows.map((row) =>
          point(
            row.observedAt,
            row.diskReadBps,
            row.diskReadBps,
            row.diskReadBps,
            row.diskReadBps,
            1,
          ),
        ),
        diskWrite: rows.map((row) =>
          point(
            row.observedAt,
            row.diskWriteBps,
            row.diskWriteBps,
            row.diskWriteBps,
            row.diskWriteBps,
            1,
          ),
        ),
        netRx: rows.map((row) =>
          point(row.observedAt, row.netRxBps, row.netRxBps, row.netRxBps, row.netRxBps, 1),
        ),
        netTx: rows.map((row) =>
          point(row.observedAt, row.netTxBps, row.netTxBps, row.netTxBps, row.netTxBps, 1),
        ),
        temperature: rows.map((row) =>
          point(
            row.observedAt,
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
    return {
      machineId,
      resolution,
      from,
      to,
      cpu: rows.map((row) =>
        point(row.bucketStart, row.cpuMin, row.cpuMax, row.cpuAvg, row.cpuLast, row.sampleCount),
      ),
      memory: rows.map((row) =>
        point(
          row.bucketStart,
          row.memoryMin,
          row.memoryMax,
          row.memoryAvg,
          row.memoryLast,
          row.sampleCount,
        ),
      ),
      storage: rows.map((row) =>
        point(
          row.bucketStart,
          row.storageAvg,
          row.storageMax,
          row.storageAvg,
          row.storageAvg,
          row.sampleCount,
        ),
      ),
      diskRead: rows.map((row) =>
        point(
          row.bucketStart,
          row.diskReadAvg,
          row.diskReadAvg,
          row.diskReadAvg,
          row.diskReadAvg,
          row.sampleCount,
        ),
      ),
      diskWrite: rows.map((row) =>
        point(
          row.bucketStart,
          row.diskWriteAvg,
          row.diskWriteAvg,
          row.diskWriteAvg,
          row.diskWriteAvg,
          row.sampleCount,
        ),
      ),
      netRx: rows.map((row) =>
        point(
          row.bucketStart,
          row.netRxAvg,
          row.netRxMax,
          row.netRxAvg,
          row.netRxAvg,
          row.sampleCount,
        ),
      ),
      netTx: rows.map((row) =>
        point(
          row.bucketStart,
          row.netTxAvg,
          row.netTxMax,
          row.netTxAvg,
          row.netTxAvg,
          row.sampleCount,
        ),
      ),
      temperature: rows.map((row) =>
        point(
          row.bucketStart,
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
