import { sql } from 'drizzle-orm'
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core'

const ms = (name: string) => integer(name)
const json = <T>(name: string) => text(name, { mode: 'json' }).$type<T>()
const bool = (name: string) => integer(name, { mode: 'boolean' })
const nowSql = sql`(unixepoch() * 1000)`

// ---------------------------------------------------------------------------
// Better Auth tables (field names must match Better Auth's core schema).
// ---------------------------------------------------------------------------

export const user = sqliteTable(
  'user',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    emailVerified: bool('emailVerified').notNull().default(false),
    image: text('image'),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updatedAt', { mode: 'timestamp_ms' }).notNull(),
    twoFactorEnabled: bool('twoFactorEnabled').default(false),
    role: text('role').default('viewer'),
    banned: bool('banned').default(false),
    banReason: text('banReason'),
    banExpires: integer('banExpires', { mode: 'timestamp_ms' }),
  },
  (t) => [uniqueIndex('user_email_unique').on(t.email)],
)

export const session = sqliteTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: integer('expiresAt', { mode: 'timestamp_ms' }).notNull(),
    token: text('token').notNull(),
    ipAddress: text('ipAddress'),
    userAgent: text('userAgent'),
    userId: text('userId')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updatedAt', { mode: 'timestamp_ms' }).notNull(),
    impersonatedBy: text('impersonatedBy'),
  },
  (t) => [
    uniqueIndex('session_token_unique').on(t.token),
    index('session_user_idx').on(t.userId),
    index('session_expiry_idx').on(t.expiresAt),
  ],
)

export const account = sqliteTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('accountId').notNull(),
    providerId: text('providerId').notNull(),
    userId: text('userId')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('accessToken'),
    refreshToken: text('refreshToken'),
    idToken: text('idToken'),
    accessTokenExpiresAt: integer('accessTokenExpiresAt', { mode: 'timestamp_ms' }),
    refreshTokenExpiresAt: integer('refreshTokenExpiresAt', { mode: 'timestamp_ms' }),
    scope: text('scope'),
    password: text('password'),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updatedAt', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [index('account_user_idx').on(t.userId)],
)

export const verification = sqliteTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: integer('expiresAt', { mode: 'timestamp_ms' }).notNull(),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updatedAt', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [index('verification_identifier_idx').on(t.identifier)],
)

export const twoFactor = sqliteTable(
  'twoFactor',
  {
    id: text('id').primaryKey(),
    secret: text('secret').notNull(),
    backupCodes: text('backupCodes').notNull(),
    userId: text('userId')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    verified: bool('verified').default(true),
    failedVerificationCount: integer('failedVerificationCount').default(0),
    lockedUntil: integer('lockedUntil', { mode: 'timestamp_ms' }),
  },
  (t) => [index('two_factor_user_idx').on(t.userId), index('two_factor_secret_idx').on(t.secret)],
)

// ---------------------------------------------------------------------------
// Machine inventory and lifecycle
// ---------------------------------------------------------------------------

export const machines = sqliteTable(
  'machines',
  {
    id: text('id').primaryKey(),
    displayName: text('display_name').notNull(),
    hostname: text('hostname').notNull().default(''),
    status: text('status').notNull().default('pending'),
    category: text('category').notNull().default('other'),
    availabilityPolicy: text('availability_policy').notNull().default('on-demand'),
    provider: text('provider'),
    tags: json<string[]>('tags').notNull().default(sql`'[]'`),
    notes: text('notes'),
    os: text('os'),
    osVersion: text('os_version'),
    kernel: text('kernel'),
    architecture: text('architecture'),
    agentVersion: text('agent_version'),
    protocolVersion: integer('protocol_version'),
    bootId: text('boot_id'),
    sessionId: text('session_id'),
    firstSeenAt: ms('first_seen_at'),
    lastSeenAt: ms('last_seen_at'),
    lastHeartbeatAt: ms('last_heartbeat_at'),
    lastObservationAt: ms('last_observation_at'),
    lastStatusChangeAt: ms('last_status_change_at'),
    uptimeSeconds: integer('uptime_seconds'),
    cpuPct: real('cpu_pct'),
    cpuCores: integer('cpu_cores'),
    memoryPct: real('memory_pct'),
    memoryUsedBytes: integer('memory_used_bytes'),
    memoryTotalBytes: integer('memory_total_bytes'),
    storagePct: real('storage_pct'),
    storageUsedBytes: integer('storage_used_bytes'),
    storageTotalBytes: integer('storage_total_bytes'),
    netRxBps: real('net_rx_bps'),
    netTxBps: real('net_tx_bps'),
    ipAddresses: json<string[]>('ip_addresses').notNull().default(sql`'[]'`),
    tailscaleDnsName: text('tailscale_dns_name'),
    monitoringEnabled: bool('monitoring_enabled').notNull().default(true),
    maintenanceUntil: ms('maintenance_until'),
    incidentsMuted: bool('incidents_muted').notNull().default(false),
    unreachableAfterSeconds: integer('unreachable_after_seconds').notNull().default(20),
    offlineAfterSeconds: integer('offline_after_seconds').notNull().default(60),
    incidentGraceSeconds: integer('incident_grace_seconds').notNull().default(120),
    agentUpdateAvailable: bool('agent_update_available').notNull().default(false),
    agentPreviousVersion: text('agent_previous_version'),
    simulated: bool('simulated').notNull().default(false),
    enrollmentMethod: text('enrollment_method').notNull().default('manual'),
    sshHost: text('ssh_host'),
    sshPort: integer('ssh_port').default(22),
    sshUsername: text('ssh_username'),
    sshCredentialRef: text('ssh_credential_ref'),
    sshHostKeyFingerprint: text('ssh_host_key_fingerprint'),
    tailscaleHostname: text('tailscale_hostname'),
    hostKeyStatus: text('host_key_status').notNull().default('unknown'),
    managementEnabled: bool('management_enabled').notNull().default(false),
    managementNetwork: text('management_network'),
    passwordlessSudo: bool('passwordless_sudo'),
    sshLastCheckedAt: ms('ssh_last_checked_at'),
    sshLastSuccessAt: ms('ssh_last_success_at'),
    managementCapabilities: json<Record<string, unknown> | null>('management_capabilities'),
    capabilities: json<string[]>('capabilities').notNull().default(sql`'[]'`),
    createdBy: text('created_by'),
    createdAt: ms('created_at').notNull().default(nowSql),
    updatedAt: ms('updated_at').notNull().default(nowSql),
  },
  (t) => [
    index('machines_status_idx').on(t.status),
    index('machines_provider_idx').on(t.provider),
    index('machines_last_seen_idx').on(t.lastSeenAt),
    index('machines_category_idx').on(t.category),
  ],
)

export const machineCredentials = sqliteTable(
  'machine_credentials',
  {
    id: text('id').primaryKey(),
    machineId: text('machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    prefix: text('prefix').notNull(),
    label: text('label').notNull().default('agent'),
    createdAt: ms('created_at').notNull().default(nowSql),
    lastUsedAt: ms('last_used_at'),
    revokedAt: ms('revoked_at'),
    revokedReason: text('revoked_reason'),
  },
  (t) => [
    uniqueIndex('machine_credentials_hash_unique').on(t.tokenHash),
    index('machine_credentials_machine_idx').on(t.machineId),
  ],
)

export const enrollmentTokens = sqliteTable(
  'enrollment_tokens',
  {
    id: text('id').primaryKey(),
    tokenHash: text('token_hash').notNull(),
    prefix: text('prefix').notNull(),
    label: text('label').notNull().default('manual enrollment'),
    createdAt: ms('created_at').notNull().default(nowSql),
    expiresAt: ms('expires_at').notNull(),
    usedAt: ms('used_at'),
    usedByMachineId: text('used_by_machine_id').references(() => machines.id, {
      onDelete: 'set null',
    }),
    machineId: text('machine_id').references(() => machines.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull().default('enroll'),
    createdBy: text('created_by'),
    autoApprove: bool('auto_approve').notNull().default(true),
  },
  (t) => [
    uniqueIndex('enrollment_tokens_hash_unique').on(t.tokenHash),
    index('enrollment_tokens_expiry_idx').on(t.expiresAt),
  ],
)

export const machineInventory = sqliteTable(
  'machine_inventory',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    machineId: text('machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    collectedAt: ms('collected_at').notNull(),
    hardware: json<Record<string, unknown>>('hardware').notNull(),
    system: json<Record<string, unknown>>('system').notNull(),
    tailscale: json<Record<string, unknown> | null>('tailscale'),
    receivedAt: ms('received_at').notNull().default(nowSql),
  },
  (t) => [index('machine_inventory_machine_time_idx').on(t.machineId, t.collectedAt)],
)

export const machineCollectors = sqliteTable(
  'machine_collectors',
  {
    machineId: text('machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    available: bool('available').notNull().default(false),
    detail: text('detail'),
    lastSuccessAt: ms('last_success_at'),
    lastErrorAt: ms('last_error_at'),
    lastError: text('last_error'),
    updatedAt: ms('updated_at').notNull().default(nowSql),
  },
  (t) => [primaryKey({ columns: [t.machineId, t.key] })],
)

export const machineUpdates = sqliteTable('machine_updates', {
  machineId: text('machine_id')
    .primaryKey()
    .references(() => machines.id, { onDelete: 'cascade' }),
  pendingCount: integer('pending_count'),
  securityCount: integer('security_count'),
  rebootRequired: bool('reboot_required'),
  detail: text('detail'),
  checkedAt: ms('checked_at').notNull(),
  updatedAt: ms('updated_at').notNull().default(nowSql),
})

export const agentSessions = sqliteTable(
  'agent_sessions',
  {
    id: text('id').primaryKey(),
    machineId: text('machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    sessionId: text('session_id').notNull(),
    bootId: text('boot_id').notNull(),
    agentVersion: text('agent_version').notNull(),
    protocolVersion: integer('protocol_version').notNull(),
    startedAt: ms('started_at').notNull(),
    lastSeenAt: ms('last_seen_at').notNull(),
    endedAt: ms('ended_at'),
    endReason: text('end_reason'),
    lastSequence: integer('last_sequence').notNull().default(0),
  },
  (t) => [
    uniqueIndex('agent_sessions_session_unique').on(t.sessionId),
    index('agent_sessions_machine_idx').on(t.machineId, t.startedAt),
  ],
)

export const availabilityEvents = sqliteTable(
  'availability_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    machineId: text('machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
    at: ms('at').notNull().default(nowSql),
    details: json<Record<string, unknown> | null>('details'),
  },
  (t) => [index('availability_events_machine_time_idx').on(t.machineId, t.at)],
)

// ---------------------------------------------------------------------------
// Telemetry
// ---------------------------------------------------------------------------

export const telemetrySnapshots = sqliteTable(
  'telemetry_snapshots',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    machineId: text('machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    sessionId: text('session_id').notNull(),
    bootId: text('boot_id').notNull(),
    sequence: integer('sequence').notNull(),
    observedAt: ms('observed_at').notNull(),
    receivedAt: ms('received_at').notNull().default(nowSql),
    cpuPct: real('cpu_pct').notNull(),
    cpuUserPct: real('cpu_user_pct').notNull(),
    cpuSystemPct: real('cpu_system_pct').notNull(),
    cpuIowaitPct: real('cpu_iowait_pct').notNull(),
    cpuStealPct: real('cpu_steal_pct').notNull(),
    perCore: json<Array<number | null>>('per_core').notNull().default(sql`'[]'`),
    load1: real('load1'),
    load5: real('load5'),
    load15: real('load15'),
    memoryTotalBytes: integer('memory_total_bytes').notNull(),
    memoryUsedBytes: integer('memory_used_bytes').notNull(),
    memoryAvailableBytes: integer('memory_available_bytes').notNull(),
    memoryCachedBytes: integer('memory_cached_bytes'),
    swapTotalBytes: integer('swap_total_bytes').notNull(),
    swapUsedBytes: integer('swap_used_bytes').notNull(),
    netRxBps: real('net_rx_bps'),
    netTxBps: real('net_tx_bps'),
    diskReadBps: real('disk_read_bps'),
    diskWriteBps: real('disk_write_bps'),
    storagePct: real('storage_pct'),
    storageUsedBytes: integer('storage_used_bytes'),
    storageTotalBytes: integer('storage_total_bytes'),
    temperatureMaxC: real('temperature_max_c'),
    uptimeSeconds: integer('uptime_seconds').notNull(),
    processCount: integer('process_count'),
    gpu: json<unknown[]>('gpu'),
  },
  (t) => [
    uniqueIndex('telemetry_session_seq_unique').on(t.machineId, t.sessionId, t.sequence),
    index('telemetry_machine_time_idx').on(t.machineId, t.observedAt),
    index('telemetry_received_idx').on(t.receivedAt),
  ],
)

export const filesystemSamples = sqliteTable(
  'filesystem_samples',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    machineId: text('machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    snapshotSequence: integer('snapshot_sequence').notNull(),
    observedAt: ms('observed_at').notNull(),
    mount: text('mount').notNull(),
    fsType: text('fs_type').notNull(),
    device: text('device').notNull(),
    totalBytes: integer('total_bytes').notNull(),
    usedBytes: integer('used_bytes').notNull(),
    availableBytes: integer('available_bytes').notNull(),
    readOnly: bool('read_only').notNull().default(false),
  },
  (t) => [
    index('filesystem_machine_time_idx').on(t.machineId, t.observedAt),
    index('filesystem_machine_sequence_idx').on(t.machineId, t.snapshotSequence),
  ],
)

export const diskIoSamples = sqliteTable(
  'disk_io_samples',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    machineId: text('machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    snapshotSequence: integer('snapshot_sequence').notNull(),
    observedAt: ms('observed_at').notNull(),
    device: text('device').notNull(),
    readBytes: integer('read_bytes').notNull(),
    writeBytes: integer('write_bytes').notNull(),
    readOps: integer('read_ops').notNull(),
    writeOps: integer('write_ops').notNull(),
    utilizationPct: real('utilization_pct'),
    latencyMs: real('latency_ms'),
  },
  (t) => [
    index('disk_io_machine_time_idx').on(t.machineId, t.observedAt),
    index('disk_io_machine_sequence_idx').on(t.machineId, t.snapshotSequence),
  ],
)

export const networkInterfaceSamples = sqliteTable(
  'network_interface_samples',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    machineId: text('machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    snapshotSequence: integer('snapshot_sequence').notNull(),
    observedAt: ms('observed_at').notNull(),
    interface: text('interface').notNull(),
    rxBytes: integer('rx_bytes').notNull(),
    txBytes: integer('tx_bytes').notNull(),
    rxPackets: integer('rx_packets').notNull(),
    txPackets: integer('tx_packets').notNull(),
    rxErrors: integer('rx_errors').notNull(),
    txErrors: integer('tx_errors').notNull(),
    rxDropped: integer('rx_dropped').notNull(),
    txDropped: integer('tx_dropped').notNull(),
    rxBps: real('rx_bps'),
    txBps: real('tx_bps'),
    classification: text('classification').notNull().default('unknown'),
  },
  (t) => [
    index('network_sample_machine_time_idx').on(t.machineId, t.observedAt),
    index('network_sample_iface_idx').on(t.machineId, t.interface, t.observedAt),
    index('network_sample_machine_sequence_idx').on(t.machineId, t.snapshotSequence),
  ],
)

export const networkInterfaces = sqliteTable(
  'network_interfaces',
  {
    machineId: text('machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    classification: text('classification').notNull().default('unknown'),
    addresses: json<string[]>('addresses').notNull().default(sql`'[]'`),
    speedMbps: real('speed_mbps'),
    linkUp: bool('link_up'),
    monitored: bool('monitored').notNull().default(true),
    accounting: bool('accounting').notNull().default(false),
    lastSeenAt: ms('last_seen_at'),
  },
  (t) => [primaryKey({ columns: [t.machineId, t.name] })],
)

export const networkState = sqliteTable(
  'network_state',
  {
    machineId: text('machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    interface: text('interface').notNull(),
    lastRxBytes: integer('last_rx_bytes').notNull(),
    lastTxBytes: integer('last_tx_bytes').notNull(),
    lastRxPackets: integer('last_rx_packets').notNull(),
    lastTxPackets: integer('last_tx_packets').notNull(),
    lastObservedAt: ms('last_observed_at').notNull(),
    lastBootId: text('last_boot_id').notNull(),
    lastSessionId: text('last_session_id').notNull(),
    resets: integer('resets').notNull().default(0),
    updatedAt: ms('updated_at').notNull().default(nowSql),
  },
  (t) => [primaryKey({ columns: [t.machineId, t.interface] })],
)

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

export const telemetryRollups = sqliteTable(
  'telemetry_rollups',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    machineId: text('machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    resolution: text('resolution').notNull(),
    bucketStart: ms('bucket_start').notNull(),
    sampleCount: integer('sample_count').notNull(),
    coverageMs: integer('coverage_ms').notNull(),
    cpuAvg: real('cpu_avg'),
    cpuMin: real('cpu_min'),
    cpuMax: real('cpu_max'),
    cpuLast: real('cpu_last'),
    memoryAvg: real('memory_avg'),
    memoryMin: real('memory_min'),
    memoryMax: real('memory_max'),
    memoryLast: real('memory_last'),
    storageAvg: real('storage_avg'),
    storageMax: real('storage_max'),
    netRxAvg: real('net_rx_avg'),
    netRxMax: real('net_rx_max'),
    netTxAvg: real('net_tx_avg'),
    netTxMax: real('net_tx_max'),
    diskReadAvg: real('disk_read_avg'),
    diskWriteAvg: real('disk_write_avg'),
    temperatureAvg: real('temperature_avg'),
    temperatureMax: real('temperature_max'),
  },
  (t) => [
    uniqueIndex('rollups_machine_res_bucket_unique').on(t.machineId, t.resolution, t.bucketStart),
    index('rollups_bucket_idx').on(t.resolution, t.bucketStart),
  ],
)

export const networkUsageHourly = sqliteTable(
  'network_usage_hourly',
  {
    machineId: text('machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    interface: text('interface').notNull(),
    bucketStart: ms('bucket_start').notNull(),
    rxBytes: integer('rx_bytes').notNull().default(0),
    txBytes: integer('tx_bytes').notNull().default(0),
    rxPackets: integer('rx_packets').notNull().default(0),
    txPackets: integer('tx_packets').notNull().default(0),
    coverageMs: integer('coverage_ms').notNull().default(0),
    sampleCount: integer('sample_count').notNull().default(0),
    incomplete: bool('incomplete').notNull().default(false),
    updatedAt: ms('updated_at').notNull().default(nowSql),
  },
  (t) => [
    primaryKey({ columns: [t.machineId, t.interface, t.bucketStart] }),
    index('network_hourly_bucket_idx').on(t.bucketStart),
  ],
)

export const networkUsageDaily = sqliteTable(
  'network_usage_daily',
  {
    machineId: text('machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    interface: text('interface').notNull(),
    dayStart: ms('day_start').notNull(),
    rxBytes: integer('rx_bytes').notNull().default(0),
    txBytes: integer('tx_bytes').notNull().default(0),
    coverageMs: integer('coverage_ms').notNull().default(0),
    incomplete: bool('incomplete').notNull().default(false),
    updatedAt: ms('updated_at').notNull().default(nowSql),
  },
  (t) => [
    primaryKey({ columns: [t.machineId, t.interface, t.dayStart] }),
    index('network_daily_day_idx').on(t.dayStart),
  ],
)

export const aggregationState = sqliteTable('aggregation_state', {
  key: text('key').primaryKey(),
  lastBucketStart: ms('last_bucket_start').notNull().default(0),
  updatedAt: ms('updated_at').notNull().default(nowSql),
})

// ---------------------------------------------------------------------------
// Provider quotas
// ---------------------------------------------------------------------------

export const providerQuotaGroups = sqliteTable('provider_quota_groups', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  provider: text('provider').notNull().default('custom'),
  monthlyOutboundLimitBytes: integer('monthly_outbound_limit_bytes'),
  monthlyInboundLimitBytes: integer('monthly_inbound_limit_bytes'),
  resetDay: integer('reset_day').notNull().default(1),
  softThresholdPct: real('soft_threshold_pct').notNull().default(80),
  notes: text('notes'),
  createdAt: ms('created_at').notNull().default(nowSql),
  updatedAt: ms('updated_at').notNull().default(nowSql),
})

export const providerQuotaMembers = sqliteTable(
  'provider_quota_members',
  {
    groupId: text('group_id')
      .notNull()
      .references(() => providerQuotaGroups.id, { onDelete: 'cascade' }),
    machineId: text('machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.machineId] })],
)

// ---------------------------------------------------------------------------
// Services and containers
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Synthetic monitoring
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Alerts
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Provisioning and releases
// ---------------------------------------------------------------------------

export const provisioningJobs = sqliteTable(
  'provisioning_jobs',
  {
    id: text('id').primaryKey(),
    machineId: text('machine_id').references(() => machines.id, { onDelete: 'set null' }),
    type: text('type').notNull(),
    status: text('status').notNull().default('queued'),
    steps: json<unknown[]>('steps').notNull().default(sql`'[]'`),
    host: text('host'),
    port: integer('port'),
    username: text('username'),
    credentialRef: text('credential_ref'),
    hostKeyFingerprint: text('host_key_fingerprint'),
    releaseId: text('release_id').references(() => agentReleases.id, { onDelete: 'set null' }),
    previousReleaseId: text('previous_release_id'),
    action: text('action'),
    params: json<Record<string, unknown>>('params').notNull().default(sql`'{}'`),
    rolloutId: text('rollout_id'),
    deferredUntil: ms('deferred_until'),
    idempotencyKey: text('idempotency_key'),
    requestedBy: text('requested_by'),
    error: text('error'),
    output: text('output'),
    attempt: integer('attempt').notNull().default(0),
    cancelRequested: bool('cancel_requested').notNull().default(false),
    leaseUntil: ms('lease_until'),
    createdAt: ms('created_at').notNull().default(nowSql),
    startedAt: ms('started_at'),
    finishedAt: ms('finished_at'),
    updatedAt: ms('updated_at').notNull().default(nowSql),
  },
  (t) => [
    index('provisioning_jobs_status_idx').on(t.status, t.createdAt),
    index('provisioning_jobs_machine_idx').on(t.machineId, t.createdAt),
    index('provisioning_jobs_rollout_idx').on(t.rolloutId),
    uniqueIndex('provisioning_jobs_idempotency_unique').on(t.idempotencyKey),
  ],
)

export const sshHostKeys = sqliteTable(
  'ssh_host_keys',
  {
    host: text('host').notNull(),
    port: integer('port').notNull(),
    keyType: text('key_type').notNull(),
    fingerprint: text('fingerprint').notNull(),
    publicKey: text('public_key').notNull(),
    status: text('status').notNull().default('pending'),
    firstSeenAt: ms('first_seen_at').notNull().default(nowSql),
    approvedAt: ms('approved_at'),
    approvedBy: text('approved_by'),
  },
  (t) => [primaryKey({ columns: [t.host, t.port, t.keyType] })],
)

export const agentReleases = sqliteTable(
  'agent_releases',
  {
    id: text('id').primaryKey(),
    version: text('version').notNull(),
    arch: text('arch').notNull(),
    checksum: text('checksum').notNull(),
    sizeBytes: integer('size_bytes').notNull().default(0),
    protocolVersion: integer('protocol_version').notNull(),
    buildTimestamp: ms('build_timestamp').notNull(),
    notes: text('notes'),
    channel: text('channel').notNull().default('stable'),
    artifactPath: text('artifact_path').notNull(),
    manifest: text('manifest'),
    createdAt: ms('created_at').notNull().default(nowSql),
  },
  (t) => [uniqueIndex('agent_releases_version_arch_unique').on(t.version, t.arch)],
)

// ---------------------------------------------------------------------------
// Management operations, Wake-on-LAN and connectivity measurements
// ---------------------------------------------------------------------------

export const machineActionAllowlist = sqliteTable(
  'machine_action_allowlist',
  {
    id: text('id').primaryKey(),
    machineId: text('machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    target: text('target').notNull(),
    enabled: bool('enabled').notNull().default(true),
    config: json<Record<string, unknown>>('config').notNull().default(sql`'{}'`),
    createdBy: text('created_by'),
    createdAt: ms('created_at').notNull().default(nowSql),
    updatedAt: ms('updated_at').notNull().default(nowSql),
  },
  (t) => [uniqueIndex('machine_action_target_unique').on(t.machineId, t.kind, t.target)],
)

export const wolTargets = sqliteTable('wol_targets', {
  machineId: text('machine_id')
    .primaryKey()
    .references(() => machines.id, { onDelete: 'cascade' }),
  macAddress: text('mac_address').notNull(),
  broadcastAddress: text('broadcast_address').notNull(),
  network: text('network').notNull().default('lan'),
  relayMachineId: text('relay_machine_id').references(() => machines.id, { onDelete: 'set null' }),
  verifyTimeoutSeconds: integer('verify_timeout_seconds').notNull().default(180),
  enabled: bool('enabled').notNull().default(true),
  createdBy: text('created_by'),
  createdAt: ms('created_at').notNull().default(nowSql),
  updatedAt: ms('updated_at').notNull().default(nowSql),
})

export const latencyTargets = sqliteTable(
  'latency_targets',
  {
    id: text('id').primaryKey(),
    sourceMachineId: text('source_machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    targetMachineId: text('target_machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    transport: text('transport').notNull(),
    address: text('address').notNull(),
    method: text('method').notNull(),
    port: integer('port'),
    enabled: bool('enabled').notNull().default(true),
    isDefault: bool('is_default').notNull().default(false),
    createdBy: text('created_by'),
    createdAt: ms('created_at').notNull().default(nowSql),
    updatedAt: ms('updated_at').notNull().default(nowSql),
  },
  (t) => [
    uniqueIndex('latency_targets_unique').on(
      t.sourceMachineId,
      t.targetMachineId,
      t.address,
      t.method,
    ),
    index('latency_targets_source_idx').on(t.sourceMachineId, t.enabled),
  ],
)

export const latencyMeasurements = sqliteTable(
  'latency_measurements',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sourceMachineId: text('source_machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    targetMachineId: text('target_machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    transport: text('transport').notNull(),
    method: text('method').notNull(),
    address: text('address').notNull(),
    observedAt: ms('observed_at').notNull(),
    receivedAt: ms('received_at').notNull().default(nowSql),
    minRttMs: real('min_rtt_ms'),
    avgRttMs: real('avg_rtt_ms'),
    maxRttMs: real('max_rtt_ms'),
    jitterMs: real('jitter_ms'),
    packetLossPct: real('packet_loss_pct'),
    probeCount: integer('probe_count').notNull().default(0),
    successCount: integer('success_count').notNull().default(0),
    reachable: bool('reachable').notNull().default(false),
    directConnection: bool('direct_connection'),
    relayed: bool('relayed'),
    error: text('error'),
    sessionId: text('session_id'),
  },
  (t) => [
    uniqueIndex('latency_measurement_unique').on(
      t.sourceMachineId,
      t.targetMachineId,
      t.method,
      t.address,
      t.observedAt,
    ),
    index('latency_measurements_pair_idx').on(t.sourceMachineId, t.targetMachineId, t.observedAt),
    index('latency_measurements_time_idx').on(t.observedAt),
  ],
)

export const latencyCurrent = sqliteTable(
  'latency_current',
  {
    sourceMachineId: text('source_machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    targetMachineId: text('target_machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    transport: text('transport').notNull(),
    method: text('method').notNull(),
    address: text('address').notNull(),
    observedAt: ms('observed_at').notNull(),
    receivedAt: ms('received_at').notNull(),
    minRttMs: real('min_rtt_ms'),
    avgRttMs: real('avg_rtt_ms'),
    maxRttMs: real('max_rtt_ms'),
    jitterMs: real('jitter_ms'),
    packetLossPct: real('packet_loss_pct'),
    probeCount: integer('probe_count').notNull().default(0),
    successCount: integer('success_count').notNull().default(0),
    reachable: bool('reachable').notNull().default(false),
    directConnection: bool('direct_connection'),
    relayed: bool('relayed'),
    error: text('error'),
    lastSuccessAt: ms('last_success_at'),
    lastAttemptAt: ms('last_attempt_at'),
    updatedAt: ms('updated_at').notNull().default(nowSql),
  },
  (t) => [
    primaryKey({
      columns: [t.sourceMachineId, t.targetMachineId, t.method, t.address],
    }),
    index('latency_current_pair_idx').on(t.sourceMachineId, t.targetMachineId),
  ],
)

export const latencyRollups = sqliteTable(
  'latency_rollups',
  {
    sourceMachineId: text('source_machine_id').notNull(),
    targetMachineId: text('target_machine_id').notNull(),
    transport: text('transport').notNull(),
    method: text('method').notNull(),
    resolution: text('resolution').notNull(),
    bucket: ms('bucket').notNull(),
    minRttMs: real('min_rtt_ms'),
    avgRttMs: real('avg_rtt_ms'),
    maxRttMs: real('max_rtt_ms'),
    jitterMs: real('jitter_ms'),
    packetLossPct: real('packet_loss_pct'),
    probeCount: integer('probe_count').notNull().default(0),
    successCount: integer('success_count').notNull().default(0),
    reachableCount: integer('reachable_count').notNull().default(0),
    sampleCount: integer('sample_count').notNull().default(0),
    coverageMs: integer('coverage_ms').notNull().default(0),
  },
  (t) => [
    primaryKey({
      columns: [t.sourceMachineId, t.targetMachineId, t.method, t.resolution, t.bucket],
    }),
    index('latency_rollups_bucket_idx').on(t.resolution, t.bucket),
  ],
)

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

export const maintenanceSuppressions = sqliteTable(
  'maintenance_suppressions',
  {
    id: text('id').primaryKey(),
    machineId: text('machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    jobId: text('job_id').references(() => provisioningJobs.id, { onDelete: 'cascade' }),
    reason: text('reason').notNull(),
    until: ms('until').notNull(),
    createdAt: ms('created_at').notNull().default(nowSql),
    releasedAt: ms('released_at'),
  },
  (t) => [index('maintenance_suppressions_active_idx').on(t.machineId, t.until)],
)

export const rollouts = sqliteTable(
  'rollouts',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    status: text('status').notNull().default('running'),
    releaseId: text('release_id').references(() => agentReleases.id, { onDelete: 'set null' }),
    options: json<Record<string, unknown>>('options').notNull().default(sql`'{}'`),
    createdBy: text('created_by'),
    createdAt: ms('created_at').notNull().default(nowSql),
    startedAt: ms('started_at'),
    finishedAt: ms('finished_at'),
    updatedAt: ms('updated_at').notNull().default(nowSql),
  },
  (t) => [index('rollouts_status_idx').on(t.status, t.createdAt)],
)

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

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

export const appSettings = sqliteTable('app_settings', {
  key: text('key').primaryKey(),
  value: json<unknown>('value').notNull(),
  updatedAt: ms('updated_at').notNull().default(nowSql),
  updatedBy: text('updated_by'),
})

export const backups = sqliteTable(
  'backups',
  {
    id: text('id').primaryKey(),
    path: text('path').notNull(),
    sizeBytes: integer('size_bytes').notNull().default(0),
    checksum: text('checksum').notNull().default(''),
    status: text('status').notNull().default('pending'),
    trigger: text('trigger').notNull().default('scheduled'),
    createdAt: ms('created_at').notNull().default(nowSql),
    verifiedAt: ms('verified_at'),
    error: text('error'),
  },
  (t) => [index('backups_time_idx').on(t.createdAt)],
)

export const schemaVersion = sqliteTable('schema_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
})
