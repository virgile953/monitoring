import fs from 'node:fs'
import path from 'node:path'
import {
  alertRules,
  auditEvents,
  closeDatabase,
  type DatabaseHandle,
  openDatabase,
  runMigrations,
} from '@monitoring/database'
import type { AppConfig } from './config.ts'
import type { Logger } from './logger.ts'
import { SpeedtestSettingsService } from './services/speedtest-settings.ts'
import { createDefaultSettings, seedSettings } from './settings.ts'

export interface DatabaseRuntime extends DatabaseHandle {
  close: () => void
}

export function initDatabase(config: AppConfig, logger: Logger): DatabaseRuntime {
  for (const dir of [config.dataDir, config.backupsDir, path.dirname(config.databasePath)]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o750 })
  }
  const handle = openDatabase(config.databasePath)
  try {
    runMigrations(handle.db)
    seedSettings(handle.db, createDefaultSettings({ publicUrl: config.appUrl }))
    new SpeedtestSettingsService(handle.db, logger).seed()
    seedAlertRules(handle.db)
  } catch (error) {
    handle.sqlite.close()
    throw error
  }
  logger.info('database.ready', {
    path: config.databasePath,
    journalMode: handle.sqlite.query('PRAGMA journal_mode').get(),
  })
  return {
    ...handle,
    close: () => closeDatabase(handle),
  }
}

const DEFAULT_RULES = [
  {
    id: 'rule-machine-unavailable',
    name: 'Unexpected machine unavailability',
    kind: 'machine-unavailable',
    severity: 'critical',
    durationSeconds: 0,
    threshold: null,
    cooldownSeconds: 1800,
  },
  {
    id: 'rule-cpu-high',
    name: 'Sustained high CPU',
    kind: 'cpu-high',
    severity: 'warning',
    durationSeconds: 300,
    threshold: 90,
    cooldownSeconds: 1800,
  },
  {
    id: 'rule-memory-high',
    name: 'Sustained high memory',
    kind: 'memory-high',
    severity: 'warning',
    durationSeconds: 300,
    threshold: 90,
    cooldownSeconds: 1800,
  },
  {
    id: 'rule-filesystem-low',
    name: 'Filesystem capacity low',
    kind: 'filesystem-low',
    severity: 'warning',
    durationSeconds: 0,
    threshold: 90,
    cooldownSeconds: 3600,
  },
  {
    id: 'rule-temperature-high',
    name: 'High temperature',
    kind: 'temperature-high',
    severity: 'warning',
    durationSeconds: 120,
    threshold: 85,
    cooldownSeconds: 1800,
  },
  {
    id: 'rule-service-failed',
    name: 'Monitored service failed',
    kind: 'service-failed',
    severity: 'critical',
    durationSeconds: 60,
    threshold: null,
    cooldownSeconds: 900,
  },
  {
    id: 'rule-container-unhealthy',
    name: 'Container unhealthy',
    kind: 'container-unhealthy',
    severity: 'warning',
    durationSeconds: 120,
    threshold: null,
    cooldownSeconds: 1800,
  },
  {
    id: 'rule-network-quota',
    name: 'Network quota threshold',
    kind: 'network-quota',
    severity: 'warning',
    durationSeconds: 0,
    threshold: 90,
    cooldownSeconds: 86_400,
  },
  {
    id: 'rule-agent-outdated',
    name: 'Agent version outdated',
    kind: 'agent-outdated',
    severity: 'info',
    durationSeconds: 0,
    threshold: 30,
    cooldownSeconds: 86_400,
  },
  {
    id: 'rule-certificate-expiring',
    name: 'TLS certificate expiring',
    kind: 'certificate-expiring',
    severity: 'warning',
    durationSeconds: 0,
    threshold: 14,
    cooldownSeconds: 86_400,
  },
  {
    id: 'rule-backup-failed',
    name: 'Backup failed',
    kind: 'backup-failed',
    severity: 'critical',
    durationSeconds: 0,
    threshold: null,
    cooldownSeconds: 3600,
  },
  {
    id: 'rule-latency-high',
    name: 'Sustained high latency',
    kind: 'latency-high',
    severity: 'warning',
    durationSeconds: 300,
    threshold: 100,
    cooldownSeconds: 1800,
    enabled: false,
  },
  {
    id: 'rule-packet-loss',
    name: 'Sustained packet loss',
    kind: 'packet-loss-high',
    severity: 'warning',
    durationSeconds: 300,
    threshold: 20,
    cooldownSeconds: 1800,
    enabled: false,
  },
  {
    id: 'rule-connectivity-down',
    name: 'Connectivity lost between machines',
    kind: 'connectivity-down',
    severity: 'warning',
    durationSeconds: 180,
    threshold: null,
    cooldownSeconds: 1800,
    enabled: false,
  },
  {
    id: 'rule-tailscale-relayed',
    name: 'Tailscale relay in use',
    kind: 'tailscale-relayed',
    severity: 'info',
    durationSeconds: 600,
    threshold: null,
    cooldownSeconds: 3600,
    enabled: false,
  },
]

export function seedAlertRules(db: ReturnType<typeof openDatabase>['db']): void {
  const existing = new Set(
    db
      .select({ id: alertRules.id })
      .from(alertRules)
      .all()
      .map((row) => row.id),
  )
  const missing = DEFAULT_RULES.filter((rule) => !existing.has(rule.id))
  if (!missing.length) return
  db.transaction((tx) => {
    for (const rule of missing) {
      tx.insert(alertRules)
        .values({
          id: rule.id,
          name: rule.name,
          kind: rule.kind,
          enabled: rule.enabled ?? true,
          severity: rule.severity,
          durationSeconds: rule.durationSeconds,
          threshold: rule.threshold,
          cooldownSeconds: rule.cooldownSeconds,
          comparator: 'gt',
          destinationIds: [],
          maintenanceWindows: [],
          machineSelector: {},
        })
        .run()
    }
    tx.insert(auditEvents)
      .values({
        actorType: 'system',
        action: 'alerts.defaults.seeded',
        targetType: 'alert_rules',
        details: { count: missing.length },
      })
      .run()
  })
}
