import type { Database } from 'bun:sqlite'
import type { AppDatabase } from '@monitoring/database'
import {
  availabilityEvents,
  diskIoSamples,
  filesystemSamples,
  monitorChecks,
  networkInterfaceSamples,
  telemetryRollups,
  telemetrySnapshots,
} from '@monitoring/database'
import type { Resolution } from '@monitoring/shared'
import { HOUR } from '@monitoring/shared'
import { and, eq, lt, sql } from 'drizzle-orm'
import type { AppConfig } from '../config.ts'
import { changesOf } from '../db-utils.ts'
import type { Logger } from '../logger.ts'
import type { AggregationService } from './aggregation.ts'
import type { AuditService } from './audit.ts'
import type { EnrollmentService } from './enrollment.ts'

export interface RetentionReport {
  rawDeleted: number
  rollupsDeleted: number
  eventsDeleted: number
  checksDeleted: number
  tokensDeleted: number
  auditDeleted: number
}

export class RetentionService {
  private timer: ReturnType<typeof setInterval> | null = null
  private running = false

  constructor(
    private readonly db: AppDatabase,
    private readonly sqlite: Database,
    private readonly config: AppConfig,
    private readonly aggregation: AggregationService,
    private readonly enrollment: EnrollmentService,
    private readonly audit: AuditService,
    private readonly logger: Logger,
  ) {}

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.run(), HOUR)
    this.timer.unref?.()
    setTimeout(() => void this.run(), 120_000).unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  async run(now = Date.now()): Promise<RetentionReport> {
    if (this.running) {
      return {
        rawDeleted: 0,
        rollupsDeleted: 0,
        eventsDeleted: 0,
        checksDeleted: 0,
        tokensDeleted: 0,
        auditDeleted: 0,
      }
    }
    this.running = true
    try {
      const config = this.config
      const report: RetentionReport = {
        rawDeleted: 0,
        rollupsDeleted: 0,
        eventsDeleted: 0,
        checksDeleted: 0,
        tokensDeleted: 0,
        auditDeleted: 0,
      }

      const rawCutoff = now - config.rawRetentionHours * HOUR
      if (this.aggregation.watermark('1m') >= rawCutoff) {
        this.db.transaction((tx) => {
          tx.delete(filesystemSamples).where(lt(filesystemSamples.observedAt, rawCutoff)).run()
          tx.delete(diskIoSamples).where(lt(diskIoSamples.observedAt, rawCutoff)).run()
          tx.delete(networkInterfaceSamples)
            .where(lt(networkInterfaceSamples.observedAt, rawCutoff))
            .run()
          report.rawDeleted = changesOf(
            tx.delete(telemetrySnapshots).where(lt(telemetrySnapshots.observedAt, rawCutoff)).run(),
          )
        })
      }

      report.rollupsDeleted += this.pruneRollups(
        '1m',
        now - config.oneMinuteRetentionDays * 86_400_000,
        '15m',
      )
      report.rollupsDeleted += this.pruneRollups(
        '15m',
        now - config.fifteenMinuteRetentionDays * 86_400_000,
        '1h',
      )
      report.rollupsDeleted += this.pruneRollups(
        '1h',
        now - config.hourlyRetentionDays * 86_400_000,
        '1d',
      )

      const availabilityCutoff = now - config.availabilityRetentionDays * 86_400_000
      report.eventsDeleted = changesOf(
        this.db
          .delete(availabilityEvents)
          .where(lt(availabilityEvents.at, availabilityCutoff))
          .run(),
      )
      const checkCutoff = now - config.monitorCheckRetentionDays * 86_400_000
      report.checksDeleted = changesOf(
        this.db.delete(monitorChecks).where(lt(monitorChecks.checkedAt, checkCutoff)).run(),
      )
      report.tokensDeleted = this.enrollment.pruneExpiredTokens()
      report.auditDeleted = this.audit.prune(365)

      try {
        this.sqlite.exec('PRAGMA incremental_vacuum')
        this.sqlite.exec('PRAGMA wal_checkpoint(PASSIVE)')
      } catch {
        // Maintenance failures are non-fatal.
      }

      this.logger.info('retention.complete', { ...report })
      return report
    } finally {
      this.running = false
    }
  }

  private pruneRollups(resolution: Resolution, cutoff: number, child: Resolution): number {
    const childWatermark = this.aggregation.watermark(child)
    if (childWatermark < cutoff) return 0
    const result = this.db
      .delete(telemetryRollups)
      .where(
        and(eq(telemetryRollups.resolution, resolution), lt(telemetryRollups.bucketStart, cutoff)),
      )
      .run()
    return changesOf(result)
  }

  storageStats(): { databaseBytes: number; tableRows: number; walBytes: number } {
    const page = this.sqlite
      .query('SELECT page_count * page_size AS size FROM pragma_page_count(), pragma_page_size()')
      .get() as { size: number } | null
    const rows = this.sqlite
      .query(
        'SELECT (SELECT count(*) FROM telemetry_snapshots) + (SELECT count(*) FROM telemetry_rollups) AS c',
      )
      .get() as { c: number } | null
    return {
      databaseBytes: page?.size ?? 0,
      tableRows: rows?.c ?? 0,
      walBytes: 0,
    }
  }
}

export function tableCount(db: AppDatabase, table: string): number {
  const allowed = new Set(['telemetry_snapshots', 'telemetry_rollups', 'availability_events'])
  if (!allowed.has(table)) throw new Error('Unsupported table')
  const client = (db as unknown as { $client: Database }).$client
  const row = client.query(`SELECT count(*) AS c FROM ${table}`).get() as { c: number } | null
  return row?.c ?? 0
}

export function rolloutCutoff(now: number, days: number): number {
  return now - days * 86_400_000
}

export function sqlTrue(): ReturnType<typeof sql> {
  return sql`1`
}
