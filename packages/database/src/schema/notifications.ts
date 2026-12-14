import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { bool, json, ms, nowSql } from './_columns.ts'
import { incidents } from './incidents.ts'

export const notificationDestinations = sqliteTable('notification_destinations', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  type: text('type').notNull(),
  enabled: bool('enabled').notNull().default(true),
  configEncrypted: text('config_encrypted').notNull(),
  createdAt: ms('created_at').notNull().default(nowSql),
  updatedAt: ms('updated_at').notNull().default(nowSql),
})

export const notificationJobs = sqliteTable(
  'notification_jobs',
  {
    id: text('id').primaryKey(),
    incidentId: text('incident_id').references(() => incidents.id, { onDelete: 'cascade' }),
    destinationId: text('destination_id')
      .notNull()
      .references(() => notificationDestinations.id, { onDelete: 'cascade' }),
    event: text('event').notNull().default('incident'),
    payload: json<Record<string, unknown>>('payload').notNull(),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: ms('next_attempt_at').notNull().default(nowSql),
    lastError: text('last_error'),
    createdAt: ms('created_at').notNull().default(nowSql),
    sentAt: ms('sent_at'),
  },
  (t) => [index('notification_jobs_due_idx').on(t.status, t.nextAttemptAt)],
)

export const notificationLogs = sqliteTable(
  'notification_logs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    destinationId: text('destination_id').notNull(),
    jobId: text('job_id'),
    at: ms('at').notNull().default(nowSql),
    success: bool('success').notNull(),
    message: text('message'),
  },
  (t) => [index('notification_logs_destination_idx').on(t.destinationId, t.at)],
)
