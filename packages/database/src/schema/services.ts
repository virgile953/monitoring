import { index, integer, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { bool, ms, nowSql } from './_columns.ts'
import { machines } from './machines.ts'

export const containers = sqliteTable(
  'containers',
  {
    machineId: text('machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    containerId: text('container_id').notNull(),
    name: text('name').notNull(),
    image: text('image').notNull(),
    state: text('state').notNull(),
    status: text('status').notNull(),
    health: text('health'),
    restartCount: integer('restart_count').notNull().default(0),
    cpuPct: real('cpu_pct'),
    memoryBytes: integer('memory_bytes'),
    memoryLimitBytes: integer('memory_limit_bytes'),
    networkRxBytes: integer('network_rx_bytes'),
    networkTxBytes: integer('network_tx_bytes'),
    blockReadBytes: integer('block_read_bytes'),
    blockWriteBytes: integer('block_write_bytes'),
    createdAt: ms('created_at'),
    startedAt: ms('started_at'),
    updatedAt: ms('updated_at').notNull().default(nowSql),
  },
  (t) => [
    primaryKey({ columns: [t.machineId, t.containerId] }),
    index('containers_state_idx').on(t.state),
  ],
)

export const services = sqliteTable(
  'services',
  {
    machineId: text('machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    loadState: text('load_state').notNull().default('loaded'),
    activeState: text('active_state').notNull().default('unknown'),
    subState: text('sub_state').notNull().default('unknown'),
    unitFileState: text('unit_file_state'),
    failed: bool('failed').notNull().default(false),
    monitored: bool('monitored').notNull().default(false),
    ignored: bool('ignored').notNull().default(false),
    lastChangedAt: ms('last_changed_at'),
    updatedAt: ms('updated_at').notNull().default(nowSql),
  },
  (t) => [primaryKey({ columns: [t.machineId, t.name] })],
)
