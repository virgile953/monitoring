import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { bool, ms, nowSql } from './_columns.ts'
import { machines } from './machines.ts'

export const syntheticMonitors = sqliteTable(
  'synthetic_monitors',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    type: text('type').notNull(),
    target: text('target').notNull(),
    machineId: text('machine_id').references(() => machines.id, { onDelete: 'set null' }),
    intervalSeconds: integer('interval_seconds').notNull().default(60),
    timeoutMs: integer('timeout_ms').notNull().default(10_000),
    expectedStatus: integer('expected_status'),
    expectedResult: text('expected_result'),
    failureThreshold: integer('failure_threshold').notNull().default(3),
    recoveryThreshold: integer('recovery_threshold').notNull().default(2),
    maintenance: bool('maintenance').notNull().default(false),
    enabled: bool('enabled').notNull().default(true),
    authorizedPrivate: bool('authorized_private').notNull().default(false),
    status: text('status').notNull().default('unknown'),
    lastCheckedAt: ms('last_checked_at'),
    lastLatencyMs: real('last_latency_ms'),
    lastError: text('last_error'),
    tlsExpiresAt: ms('tls_expires_at'),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    consecutiveSuccesses: integer('consecutive_successes').notNull().default(0),
    createdAt: ms('created_at').notNull().default(nowSql),
    updatedAt: ms('updated_at').notNull().default(nowSql),
  },
  (t) => [index('monitors_due_idx').on(t.enabled, t.lastCheckedAt)],
)

export const monitorChecks = sqliteTable(
  'monitor_checks',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    monitorId: text('monitor_id')
      .notNull()
      .references(() => syntheticMonitors.id, { onDelete: 'cascade' }),
    checkedAt: ms('checked_at').notNull().default(nowSql),
    success: bool('success').notNull(),
    latencyMs: real('latency_ms'),
    statusCode: integer('status_code'),
    error: text('error'),
    tlsExpiresAt: ms('tls_expires_at'),
  },
  (t) => [index('monitor_checks_monitor_time_idx').on(t.monitorId, t.checkedAt)],
)
