import { sql } from 'drizzle-orm'
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { json, ms, nowSql } from './_columns.ts'
import { machines } from './machines.ts'

export type StoredConfigPatch = Record<string, unknown>
export type StoredEffectiveConfig = Record<string, unknown>
export type StoredConfigLimitation = {
  code: string
  collector?: string
  field?: string
}

/** Singleton row (`id = 'global'`) holding fleet-wide monitoring defaults. */
export const agentConfigurationDefaults = sqliteTable('agent_configuration_defaults', {
  id: text('id').primaryKey(),
  settings: json<StoredConfigPatch>('settings').notNull().default(sql`'{}'`),
  version: integer('version').notNull().default(1),
  updatedAt: ms('updated_at').notNull().default(nowSql),
  updatedBy: text('updated_by'),
})

export const agentConfigurationProfiles = sqliteTable(
  'agent_configuration_profiles',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    settings: json<StoredConfigPatch>('settings').notNull().default(sql`'{}'`),
    version: integer('version').notNull().default(1),
    createdAt: ms('created_at').notNull().default(nowSql),
    createdBy: text('created_by'),
    updatedAt: ms('updated_at').notNull().default(nowSql),
    updatedBy: text('updated_by'),
  },
  (t) => [
    uniqueIndex('agent_configuration_profiles_name_idx').on(t.name),
    index('agent_configuration_profiles_updated_idx').on(t.updatedAt),
  ],
)

export const agentConfigurationMachines = sqliteTable(
  'agent_configuration_machines',
  {
    machineId: text('machine_id')
      .primaryKey()
      .references(() => machines.id, { onDelete: 'cascade' }),
    mode: text('mode').notNull().default('local'),
    profileId: text('profile_id'),
    overrides: json<StoredConfigPatch>('overrides').notNull().default(sql`'{}'`),
    version: integer('version').notNull().default(1),
    /** Server lineage identifier. A restored older database keeps it so the
     * agent can reject stale revisions instead of silently downgrading. */
    generation: text('generation').notNull(),
    desiredRevision: integer('desired_revision').notNull().default(0),
    desiredDigest: text('desired_digest'),
    desiredConfig: json<StoredEffectiveConfig | null>('desired_config'),
    appliedRevision: integer('applied_revision'),
    appliedGeneration: text('applied_generation'),
    appliedDigest: text('applied_digest'),
    appliedConfig: json<StoredEffectiveConfig | null>('applied_config'),
    appliedAt: ms('applied_at'),
    appliedStatus: text('applied_status'),
    appliedReasonCode: text('applied_reason_code'),
    appliedLimitations: json<StoredConfigLimitation[]>('applied_limitations'),
    reportedSupportedCollectors: json<string[]>('reported_supported_collectors'),
    reportedActiveCollectors: json<string[]>('reported_active_collectors'),
    deliveryStatus: text('delivery_status').notNull().default('local'),
    lastAttemptAt: ms('last_attempt_at'),
    lastFailureCode: text('last_failure_code'),
    lastFailureRevision: integer('last_failure_revision'),
    lastFailureAt: ms('last_failure_at'),
    retryCount: integer('retry_count').notNull().default(0),
    nextRetryAt: ms('next_retry_at'),
    lastAckAt: ms('last_ack_at'),
    createdAt: ms('created_at').notNull().default(nowSql),
    updatedAt: ms('updated_at').notNull().default(nowSql),
    updatedBy: text('updated_by'),
  },
  (t) => [
    index('agent_configuration_machines_profile_idx').on(t.profileId),
    index('agent_configuration_machines_delivery_idx').on(t.deliveryStatus, t.nextRetryAt),
  ],
)

export const agentConfigurationRevisions = sqliteTable(
  'agent_configuration_revisions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    machineId: text('machine_id')
      .notNull()
      .references(() => machines.id, { onDelete: 'cascade' }),
    revision: integer('revision').notNull(),
    generation: text('generation').notNull(),
    mode: text('mode').notNull(),
    digest: text('digest').notNull(),
    schemaVersion: integer('schema_version').notNull().default(1),
    effectiveConfig: json<StoredEffectiveConfig | null>('effective_config'),
    previousRevision: integer('previous_revision'),
    previousDigest: text('previous_digest'),
    source: text('source').notNull(),
    action: text('action').notNull(),
    actorType: text('actor_type').notNull().default('system'),
    actorId: text('actor_id'),
    profileId: text('profile_id'),
    reason: text('reason'),
    createdAt: ms('created_at').notNull().default(nowSql),
  },
  (t) => [
    uniqueIndex('agent_configuration_revisions_machine_revision_idx').on(t.machineId, t.revision),
    index('agent_configuration_revisions_machine_created_idx').on(t.machineId, t.createdAt),
  ],
)
