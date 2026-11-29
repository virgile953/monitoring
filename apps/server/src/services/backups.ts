import { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { AppDatabase } from '@monitoring/database'
import { backups } from '@monitoring/database'
import type { BackupDTO } from '@monitoring/protocol'
import { desc, eq, lt } from 'drizzle-orm'
import type { AppConfig } from '../config.ts'
import type { Logger } from '../logger.ts'
import type { IncidentService } from './incidents.ts'

export class BackupService {
  private timer: ReturnType<typeof setInterval> | null = null
  private running = false

  constructor(
    private readonly db: AppDatabase,
    private readonly sqlite: Database,
    private readonly config: AppConfig,
    private readonly incidents: IncidentService,
    private readonly logger: Logger,
  ) {
    mkdirSync(config.backupsDir, { recursive: true })
  }

  start(): void {
    if (this.timer) return
    const intervalMs = Math.max(1, this.config.backupScheduleHours) * 3_600_000
    this.timer = setInterval(() => void this.create('scheduled'), intervalMs)
    this.timer.unref?.()
    setTimeout(() => {
      const latest = this.list(1)[0]
      if (!latest || Date.now() - latest.createdAt > intervalMs) void this.create('scheduled')
    }, 120_000).unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  list(limit = 50): BackupDTO[] {
    return this.db
      .select()
      .from(backups)
      .orderBy(desc(backups.createdAt))
      .limit(Math.min(limit, 200))
      .all()
      .map(mapBackup)
  }

  async create(trigger: 'manual' | 'scheduled' = 'manual'): Promise<BackupDTO> {
    if (this.running) throw new Error('A backup is already in progress')
    this.running = true
    const id = crypto.randomUUID()
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const path = join(this.config.backupsDir, `monitoring-${stamp}.sqlite`)
    const now = Date.now()
    this.db.insert(backups).values({ id, path, status: 'pending', trigger, createdAt: now }).run()
    try {
      const quoted = path.replace(/'/g, "''")
      this.sqlite.exec(`VACUUM INTO '${quoted}'`)
      if (!existsSync(path)) throw new Error('Backup file was not created')
      const integrity = verifyIntegrity(path)
      if (integrity !== 'ok') throw new Error(`Backup integrity check failed: ${integrity}`)
      const checksum = createHash('sha256').update(readFileSync(path)).digest('hex')
      const sizeBytes = statSync(path).size
      this.db
        .update(backups)
        .set({ status: 'verified', checksum, sizeBytes, verifiedAt: Date.now() })
        .where(eq(backups.id, id))
        .run()
      this.incidents.resolve('backup-failed:central', 'A verified database backup completed.')
      this.logger.info('backup.created', { id, path, sizeBytes, trigger })
      this.prune()
      return mapBackup(this.db.select().from(backups).where(eq(backups.id, id)).get()!)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.db
        .update(backups)
        .set({ status: 'failed', error: message, verifiedAt: Date.now() })
        .where(eq(backups.id, id))
        .run()
      this.logger.error('backup.failed', { id, error: message })
      this.incidents.raise({
        ruleId: 'rule-backup-failed',
        machineId: null,
        kind: 'backup-failed',
        severity: 'critical',
        title: 'Database backup failed',
        message,
        conditionKey: 'backup-failed:central',
        context: { trigger },
        cooldownSeconds: 3600,
      })
      throw error
    } finally {
      this.running = false
    }
  }

  prune(): void {
    const cutoff = Date.now() - this.config.backupRetentionDays * 86_400_000
    const expired = this.db.select().from(backups).where(lt(backups.createdAt, cutoff)).all()
    const keep = new Set(
      this.db
        .select()
        .from(backups)
        .orderBy(desc(backups.createdAt))
        .limit(3)
        .all()
        .map((row) => row.id),
    )
    for (const row of expired) {
      if (keep.has(row.id) || row.status !== 'verified') continue
      try {
        if (existsSync(row.path)) unlinkSync(row.path)
        this.db.delete(backups).where(eq(backups.id, row.id)).run()
      } catch (error) {
        this.logger.warn('backup.prune.failed', {
          id: row.id,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }
}

function verifyIntegrity(path: string): string {
  const db = new Database(path, { readonly: true })
  try {
    const result = db.query('PRAGMA integrity_check').get() as { integrity_check: string } | null
    return result?.integrity_check ?? 'unknown'
  } finally {
    db.close()
  }
}

function mapBackup(row: typeof backups.$inferSelect): BackupDTO {
  return {
    id: row.id,
    path: row.path,
    sizeBytes: row.sizeBytes,
    checksum: row.checksum,
    status: row.status,
    createdAt: row.createdAt,
    verifiedAt: row.verifiedAt,
    error: row.error,
    trigger: row.trigger,
  }
}
