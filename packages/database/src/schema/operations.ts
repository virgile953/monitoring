import { sql } from 'drizzle-orm'
import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { json, ms, nowSql } from './_columns.ts'
import { machines } from './machines.ts'
import { provisioningJobs } from './provisioning.ts'

export const agentCommands = sqliteTable(
  'agent_commands',
  {
    id: text('id').primaryKey(),
    machineId: text('machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    jobId: text('job_id').references(() => provisioningJobs.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    payload: json<Record<string, unknown>>('payload').notNull().default(sql`'{}'`),
    status: text('status').notNull().default('pending'),
    result: json<Record<string, unknown> | null>('result'),
    error: text('error'),
    createdAt: ms('created_at').notNull().default(nowSql),
    sentAt: ms('sent_at'),
    completedAt: ms('completed_at'),
    expiresAt: ms('expires_at').notNull(),
  },
  (t) => [
    index('agent_commands_pending_idx').on(t.status, t.createdAt),
    index('agent_commands_machine_idx').on(t.machineId, t.createdAt),
  ],
)
