import { sql } from 'drizzle-orm'
import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { bool, json, ms, nowSql } from './_columns.ts'
import { machines } from './machines.ts'

export interface StoredSpeedtestPoint {
  t: number
  mbps: number
  phase: string
}

export interface StoredSpeedtestAttempt {
  serverId: string
  serverName: string
  host: string
  port: number
  phase: string
  reason: string
  code: string | null
  at: number
  connected: boolean
}

export interface StoredSpeedtestFallback {
  fromServerId: string
  fromServerName: string
  toServerId: string
  toServerName: string
  reason: string
  at: number
}

export const speedTests = sqliteTable(
  'speed_tests',
  {
    id: text('id').primaryKey(),
    machineId: text('machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    commandId: text('command_id'),
    status: text('status').notNull().default('queued'),
    phase: text('phase').notNull().default('queued'),
    target: text('target').notNull(),
    targetKind: text('target_kind').notNull().default('monitoring-server'),
    provider: text('provider').notNull().default('custom'),
    serverId: text('server_id'),
    serverName: text('server_name'),
    targetHost: text('target_host').notNull().default(''),
    targetPort: integer('target_port').notNull().default(0),
    resolvedIp: text('resolved_ip'),
    downloadPort: integer('download_port'),
    uploadPort: integer('upload_port'),
    transport: text('transport').notNull().default('tcp'),
    durationSeconds: integer('duration_seconds').notNull().default(10),
    downloadDurationSeconds: integer('download_duration_seconds'),
    uploadDurationSeconds: integer('upload_duration_seconds'),
    requestedStreams: integer('requested_streams'),
    effectiveStreams: integer('effective_streams'),
    actualDownloadDurationMs: integer('actual_download_duration_ms'),
    actualUploadDurationMs: integer('actual_upload_duration_ms'),
    portStrategy: text('port_strategy'),
    mode: text('mode').notNull().default('iperf3'),
    requestedBy: text('requested_by'),
    latencyMs: real('latency_ms'),
    jitterMs: real('jitter_ms'),
    downloadMbps: real('download_mbps'),
    uploadMbps: real('upload_mbps'),
    bytesTransferred: integer('bytes_transferred').notNull().default(0),
    estimatedTrafficBytes: integer('estimated_traffic_bytes'),
    selectionMs: integer('selection_ms'),
    errorCode: text('error_code'),
    error: text('error'),
    samples: json<StoredSpeedtestPoint[]>('samples').notNull().default(sql`'[]'`),
    connectionAttempts: json<StoredSpeedtestAttempt[]>('connection_attempts')
      .notNull()
      .default(sql`'[]'`),
    serverFallbacks: json<StoredSpeedtestFallback[]>('server_fallbacks')
      .notNull()
      .default(sql`'[]'`),
    configSnapshot: json<Record<string, unknown> | null>('config_snapshot'),
    createdAt: ms('created_at').notNull().default(nowSql),
    startedAt: ms('started_at'),
    finishedAt: ms('finished_at'),
    expiresAt: ms('expires_at').notNull(),
    updatedAt: ms('updated_at').notNull().default(nowSql),
  },
  (t) => [
    index('speed_tests_machine_time_idx').on(t.machineId, t.createdAt),
    index('speed_tests_active_idx').on(t.status, t.expiresAt),
    index('speed_tests_server_time_idx').on(t.serverId, t.createdAt),
  ],
)

export const speedtestServers = sqliteTable(
  'speedtest_servers',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    provider: text('provider').notNull().default('external-iperf3'),
    host: text('host').notNull(),
    portExpression: text('port_expression').notNull(),
    transports: json<string[]>('transports').notNull().default(sql`'["tcp"]'`),
    country: text('country').notNull().default(''),
    city: text('city'),
    region: text('region'),
    capacityMbps: integer('capacity_mbps'),
    ipVersions: json<string[]>('ip_versions').notNull().default(sql`'["4"]'`),
    directions: json<string[]>('directions').notNull().default(sql`'["download","upload"]'`),
    maxDurationSeconds: integer('max_duration_seconds'),
    maxStreams: integer('max_streams'),
    maxBitrateMbps: integer('max_bitrate_mbps'),
    priority: integer('priority').notNull().default(100),
    enabled: bool('enabled').notNull().default(true),
    classification: text('classification').notNull().default('public'),
    documentationUrl: text('documentation_url'),
    notes: text('notes'),
    builtin: bool('builtin').notNull().default(false),
    createdAt: ms('created_at').notNull().default(nowSql),
    updatedAt: ms('updated_at').notNull().default(nowSql),
  },
  (t) => [index('speedtest_servers_priority_idx').on(t.priority, t.name)],
)

export const speedtestMachineDefaults = sqliteTable('speedtest_machine_defaults', {
  machineId: text('machine_id')
    .primaryKey()
    .references(() => machines.id, { onDelete: 'cascade' }),
  overrides: json<Record<string, unknown>>('overrides').notNull().default(sql`'{}'`),
  updatedAt: ms('updated_at').notNull().default(nowSql),
  updatedBy: text('updated_by'),
})
