import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { json, ms, nowSql } from './_columns.ts'
import { alertRules } from './alerts.ts'
import { machines } from './machines.ts'
import { syntheticMonitors } from './monitors.ts'

export const incidents = sqliteTable(
  'incidents',
  {
    id: text('id').primaryKey(),
    ruleId: text('rule_id').references(() => alertRules.id, { onDelete: 'set null' }),
    machineId: text('machine_id').references(() => machines.id, { onDelete: 'cascade' }),
    monitorId: text('monitor_id').references(() => syntheticMonitors.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    severity: text('severity').notNull(),
    status: text('status').notNull().default('open'),
    title: text('title').notNull(),
    message: text('message').notNull(),
    conditionKey: text('condition_key').notNull(),
    dedupeKey: text('dedupe_key').notNull(),
    startedAt: ms('started_at').notNull().default(nowSql),
    acknowledgedAt: ms('acknowledged_at'),
    acknowledgedBy: text('acknowledged_by'),
    resolvedAt: ms('resolved_at'),
    lastNotifiedAt: ms('last_notified_at'),
    context: json<Record<string, unknown> | null>('context'),
    createdAt: ms('created_at').notNull().default(nowSql),
    updatedAt: ms('updated_at').notNull().default(nowSql),
  },
  (t) => [
    uniqueIndex('incidents_dedupe_unique').on(t.dedupeKey),
    index('incidents_status_idx').on(t.status, t.severity),
    index('incidents_machine_idx').on(t.machineId, t.startedAt),
  ],
)

export const incidentEvents = sqliteTable(
  'incident_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    incidentId: text('incident_id')
      .notNull()
      .references(() => incidents.id, { onDelete: 'cascade' }),
    at: ms('at').notNull().default(nowSql),
    type: text('type').notNull(),
    message: text('message').notNull(),
    actor: text('actor'),
  },
  (t) => [index('incident_events_incident_idx').on(t.incidentId, t.at)],
)
