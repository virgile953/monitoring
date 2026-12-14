import { sql } from 'drizzle-orm'
import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { json, ms, nowSql } from './_columns.ts'
import { machines } from './machines.ts'

export interface StoredProcessSample {
  pid: number
  startedAt: number
  name: string
  command: string
  state: string
  threads: number
  cpuPct: number | null
  cpuLazyPct: number | null
  memoryBytes: number
  memoryPct: number
}

export const processStates = sqliteTable('process_states', {
  machineId: text('machine_id')
    .primaryKey()
    .references(() => machines.id, { onDelete: 'cascade' }),
  observedAt: ms('observed_at').notNull(),
  receivedAt: ms('received_at').notNull(),
  totalProcessCount: integer('total_process_count').notNull(),
  processes: json<StoredProcessSample[]>('processes').notNull().default(sql`'[]'`),
  lastHistoryAt: ms('last_history_at'),
  updatedAt: ms('updated_at').notNull().default(nowSql),
})

export const processSamples = sqliteTable(
  'process_samples',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    machineId: text('machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    observedAt: ms('observed_at').notNull(),
    pid: integer('pid').notNull(),
    startedAt: ms('started_at').notNull(),
    name: text('name').notNull(),
    command: text('command').notNull(),
    state: text('state').notNull(),
    threads: integer('threads').notNull(),
    cpuPct: real('cpu_pct'),
    cpuLazyPct: real('cpu_lazy_pct'),
    memoryBytes: integer('memory_bytes').notNull(),
    memoryPct: real('memory_pct').notNull(),
  },
  (t) => [
    uniqueIndex('process_sample_unique').on(t.machineId, t.pid, t.startedAt, t.observedAt),
    index('process_sample_machine_time_idx').on(t.machineId, t.observedAt),
    index('process_sample_process_time_idx').on(t.machineId, t.pid, t.startedAt, t.observedAt),
  ],
)
