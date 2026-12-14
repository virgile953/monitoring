import { sql } from 'drizzle-orm'
import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { bool, json, ms, nowSql } from './_columns.ts'

export const alertRules = sqliteTable(
  'alert_rules',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    kind: text('kind').notNull(),
    enabled: bool('enabled').notNull().default(true),
    severity: text('severity').notNull().default('warning'),
    threshold: real('threshold'),
    comparator: text('comparator').notNull().default('gt'),
    durationSeconds: integer('duration_seconds').notNull().default(300),
    cooldownSeconds: integer('cooldown_seconds').notNull().default(900),
    recoveryThreshold: real('recovery_threshold'),
    machineSelector: json<Record<string, unknown>>('machine_selector').notNull().default(sql`'{}'`),
    maintenanceWindows: json<unknown[]>('maintenance_windows').notNull().default(sql`'[]'`),
    destinationIds: json<string[]>('destination_ids').notNull().default(sql`'[]'`),
    createdAt: ms('created_at').notNull().default(nowSql),
    updatedAt: ms('updated_at').notNull().default(nowSql),
  },
  (t) => [index('alert_rules_kind_idx').on(t.kind)],
)
