import type { Database } from 'bun:sqlite'
import type { AppDatabase } from '@monitoring/database'
import {
  availabilityEvents,
  monitorChecks,
  speedTests,
  telemetryRollups,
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

const RAW_DELETE_BATCH = 5000

export interface RetentionReport {
  rawDeleted: number
  rollupsDeleted: number
  eventsDeleted: number
  checksDeleted: number
  tokensDeleted: number
  auditDeleted: number
  speedtestsDeleted: number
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
        speedtestsDeleted: 0,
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
        speedtestsDeleted: 0,
      }

      const rawCutoff = now - config.rawRetentionHours * HOUR
      if (this.aggregation.watermark('1m') >= rawCutoff) {
        report.rawDeleted = await this.deleteRawBefore(rawCutoff)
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
      const speedtestCutoff = now - config.speedtestRetentionDays * 86_400_000
      report.speedtestsDeleted = changesOf(
        this.db.delete(speedTests).where(lt(speedTests.createdAt, speedtestCutoff)).run(),
      )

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

  /**
   * Delete raw samples in small, machine-scoped batches. A single global
   * `observed_at < cutoff` delete cannot use the composite per-machine
   * indexes and old versions of this job could stall the event loop for a
   * minute on a database with millions of interface samples.
   */
  private async deleteRawBefore(cutoff: number): Promise<number> {
    const tables = [
      'filesystem_samples',
      'disk_io_samples',
      'network_interface_samples',
      'process_samples',
      'telemetry_snapshots',
    ] as const
    const machines = this.sqlite.query('SELECT id FROM machines').all() as { id: string }[]
    let deleted = 0
    for (const table of tables) {
      const statement = this.sqlite.prepare(
        `DELETE FROM ${table} WHERE rowid IN (
           SELECT rowid FROM ${table}
           WHERE machine_id = ? AND observed_at < ?
           LIMIT ${RAW_DELETE_BATCH}
         )`,
      )
      for (const machine of machines) {
        for (;;) {
          const result = statement.run(machine.id, cutoff)
          const changes = Number(result.changes ?? 0)
          deleted += changes
          if (changes < RAW_DELETE_BATCH) break
          await Bun.sleep(0)
        }
      }
    }
    return deleted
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
