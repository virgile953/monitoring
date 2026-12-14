import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { bool } from './_columns.ts'

export const softwareUpdateSettings = sqliteTable('software_update_settings', {
  id: text('id').primaryKey(),
  enabled: bool('enabled').notNull().default(true),
  offline: bool('offline').notNull().default(false),
  activeSource: text('active_source').notNull().default('local'),
  sourceUrl: text('source_url'),
  sourceName: text('source_name').notNull().default('Local operator artifacts'),
  serverChannel: text('server_channel').notNull().default('stable'),
  agentChannel: text('agent_channel').notNull().default('stable'),
  automaticChecks: bool('automatic_checks').notNull().default(false),
  checkIntervalMinutes: integer('check_interval_minutes').notNull().default(360),
  automaticDownload: bool('automatic_download').notNull().default(false),
  cacheRetention: integer('cache_retention').notNull().default(3),
  version: integer('version').notNull().default(1),
  lastAttemptAt: integer('last_attempt_at'),
  lastSuccessAt: integer('last_success_at'),
  lastError: text('last_error'),
  nextCheckAt: integer('next_check_at'),
  updatedAt: integer('updated_at').notNull(),
})

export const releaseCatalogCache = sqliteTable('release_catalog_cache', {
  sourceId: text('source_id').primaryKey(),
  etag: text('etag'),
  lastModified: text('last_modified'),
  catalogJson: text('catalog_json').notNull(),
  fetchedAt: integer('fetched_at').notNull(),
})

export const releaseCatalogEntries = sqliteTable(
  'release_catalog_entries',
  {
    id: text('id').primaryKey(),
    sourceId: text('source_id').notNull(),
    component: text('component').notNull(),
    version: text('version').notNull(),
    channel: text('channel').notNull(),
    releaseId: text('release_id').notNull(),
    publishedAt: integer('published_at').notNull(),
    sourceRevision: text('source_revision'),
    notes: text('notes'),
    minimumServerVersion: text('minimum_server_version'),
    protocolMin: integer('protocol_min'),
    protocolMax: integer('protocol_max'),
    databaseMigration: text('database_migration'),
    upgradeNotes: text('upgrade_notes'),
    rollbackNotes: text('rollback_notes'),
    catalogJson: text('catalog_json').notNull(),
    verifiedAt: integer('verified_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('release_catalog_entry_identity').on(t.sourceId, t.component, t.version),
    index('release_catalog_entry_component_idx').on(t.component, t.channel),
  ],
)

export type ArtifactDownloadStatus =
  | 'available'
  | 'queued'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'failed'
  | 'removed'

export const artifactDownloads = sqliteTable(
  'artifact_downloads',
  {
    id: text('id').primaryKey(),
    sourceId: text('source_id').notNull(),
    component: text('component').notNull(),
    version: text('version').notNull(),
    channel: text('channel').notNull(),
    releaseId: text('release_id').notNull(),
    platform: text('platform').notNull(),
    architecture: text('architecture').notNull(),
    artifactName: text('artifact_name').notNull(),
    checksum: text('checksum').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    url: text('url'),
    status: text('status').$type<ArtifactDownloadStatus>().notNull(),
    cachePath: text('cache_path'),
    bytesDownloaded: integer('bytes_downloaded').notNull().default(0),
    error: text('error'),
    attempts: integer('attempts').notNull().default(0),
    pinned: bool('pinned').notNull().default(false),
    operatorSupplied: bool('operator_supplied').notNull().default(false),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    completedAt: integer('completed_at'),
  },
  (t) => [
    uniqueIndex('artifact_download_identity').on(
      t.component,
      t.version,
      t.platform,
      t.architecture,
      t.checksum,
    ),
    index('artifact_download_status_idx').on(t.status),
  ],
)
