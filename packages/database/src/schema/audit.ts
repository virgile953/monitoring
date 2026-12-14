import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { json, ms, nowSql } from './_columns.ts'

export const auditEvents = sqliteTable(
  'audit_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    at: ms('at').notNull().default(nowSql),
    actorType: text('actor_type').notNull(),
    actorId: text('actor_id'),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    ip: text('ip'),
    details: json<Record<string, unknown> | null>('details'),
  },
  (t) => [index('audit_events_time_idx').on(t.at), index('audit_events_action_idx').on(t.action)],
)
