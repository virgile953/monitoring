import type { AppDatabase } from '@monitoring/database'
import { appSettings, speedtestMachineDefaults, speedtestServers } from '@monitoring/database'
import type {
  SpeedtestServerDTO,
  SpeedtestServerInput,
  SpeedtestSettingsDTO,
} from '@monitoring/protocol'
import { BUILTIN_SPEEDTEST_SERVERS } from '@monitoring/protocol'
import { asc, desc, eq } from 'drizzle-orm'
import type { Logger } from '../../logger.ts'
import { SpeedtestError } from '../speedtest-errors.ts'
import { mapServerRow, normalizeServerInput } from './server-input.ts'

const REGISTRY_SEED_KEY = 'speedtest.registry.seeded'

/**
 * Owns the configured speedtest server catalog: seeding, CRUD, ordering and
 * cleanup of references when a server is removed. It deliberately does not
 * resolve effective settings or rank candidates; that belongs to the settings
 * service and the pure selection policy.
 */
export class SpeedtestServerRegistry {
  constructor(
    private readonly db: AppDatabase,
    private readonly logger: Logger,
    private readonly globalSettings: () => SpeedtestSettingsDTO,
    private readonly clearPreferredServer: () => void,
  ) {}

  /** Idempotent factory seeding. A marker prevents recreating deleted entries. */
  seed(): void {
    if (this.readSeedMarker()) return
    const inserted = this.insertBuiltins()
    this.writeSeedMarker()
    this.logger.info('speedtest.registry.seeded', { servers: inserted })
  }

  list(): SpeedtestServerDTO[] {
    return this.db
      .select()
      .from(speedtestServers)
      .orderBy(asc(speedtestServers.priority), asc(speedtestServers.name))
      .all()
      .map(mapServerRow)
  }

  get(id: string): SpeedtestServerDTO {
    const row = this.db.select().from(speedtestServers).where(eq(speedtestServers.id, id)).get()
    if (!row) throw new SpeedtestError('server_not_found', 'Speedtest server not found', 404)
    return mapServerRow(row)
  }

  exists(id: string): boolean {
    return Boolean(
      this.db
        .select({ id: speedtestServers.id })
        .from(speedtestServers)
        .where(eq(speedtestServers.id, id))
        .get(),
    )
  }

  create(input: SpeedtestServerInput): SpeedtestServerDTO {
    const normalized = normalizeServerInput(input, this.globalSettings().maxExpandedPorts)
    if (this.exists(normalized.id)) {
      throw new SpeedtestError('server_exists', 'A server with this id already exists', 409)
    }
    const now = Date.now()
    this.db
      .insert(speedtestServers)
      .values({ ...normalized, builtin: false, createdAt: now, updatedAt: now })
      .run()
    this.logger.info('speedtest.server.created', { serverId: normalized.id })
    return this.get(normalized.id)
  }

  update(id: string, input: SpeedtestServerInput): SpeedtestServerDTO {
    const existing = this.db
      .select({ id: speedtestServers.id })
      .from(speedtestServers)
      .where(eq(speedtestServers.id, id))
      .get()
    if (!existing) throw new SpeedtestError('server_not_found', 'Speedtest server not found', 404)
    const normalized = normalizeServerInput(
      { ...input, id },
      this.globalSettings().maxExpandedPorts,
    )
    this.db
      .update(speedtestServers)
      .set({ ...normalized, updatedAt: Date.now() })
      .where(eq(speedtestServers.id, id))
      .run()
    this.logger.info('speedtest.server.updated', { serverId: id })
    return this.get(id)
  }

  delete(id: string): void {
    if (!this.exists(id)) {
      throw new SpeedtestError('server_not_found', 'Speedtest server not found', 404)
    }
    this.db.delete(speedtestServers).where(eq(speedtestServers.id, id)).run()
    if (this.globalSettings().preferredServerId === id) {
      this.clearPreferredServer()
    }
    this.clearMachineReferences((serverId) => serverId === id)
    this.logger.info('speedtest.server.deleted', { serverId: id })
  }

  duplicate(id: string): SpeedtestServerDTO {
    const source = this.get(id)
    let suffix = 1
    let nextId = `${source.id}-copy`
    while (this.exists(nextId)) {
      suffix += 1
      nextId = `${source.id}-copy-${suffix}`
    }
    const maxPriority = this.db
      .select({ priority: speedtestServers.priority })
      .from(speedtestServers)
      .orderBy(desc(speedtestServers.priority))
      .limit(1)
      .get()
    return this.create({
      ...source,
      id: nextId,
      name: `${source.name} (copy)`,
      priority: (maxPriority?.priority ?? source.priority) + 10,
    })
  }

  setEnabled(id: string, enabled: boolean): SpeedtestServerDTO {
    this.get(id)
    this.db
      .update(speedtestServers)
      .set({ enabled, updatedAt: Date.now() })
      .where(eq(speedtestServers.id, id))
      .run()
    this.logger.info('speedtest.server.enabled', { serverId: id, enabled })
    return this.get(id)
  }

  reorder(ids: string[]): SpeedtestServerDTO[] {
    if (!Array.isArray(ids) || !ids.length) {
      throw new SpeedtestError('invalid_configuration', 'A server order is required', 422)
    }
    if (new Set(ids).size !== ids.length) {
      throw new SpeedtestError('invalid_configuration', 'Duplicate server id in order', 422)
    }
    const existing = this.list()
    const known = new Set(existing.map((server) => server.id))
    for (const id of ids) {
      if (!known.has(id)) {
        throw new SpeedtestError('invalid_configuration', `Unknown server ${id}`, 422)
      }
    }
    const ordered = [
      ...ids,
      ...existing.map((server) => server.id).filter((id) => !ids.includes(id)),
    ]
    this.db.transaction((tx) => {
      ordered.forEach((id, index) => {
        tx.update(speedtestServers)
          .set({ priority: (index + 1) * 10, updatedAt: Date.now() })
          .where(eq(speedtestServers.id, id))
          .run()
      })
    })
    return this.list()
  }

  restoreBuiltins(): { inserted: number } {
    const inserted = this.insertBuiltins()
    this.logger.info('speedtest.registry.restored', { inserted })
    return { inserted }
  }

  reset(): { servers: number } {
    this.db.delete(speedtestServers).run()
    this.insertBuiltins()
    const settings = this.globalSettings()
    if (
      settings.preferredServerId &&
      !BUILTIN_SPEEDTEST_SERVERS.some((server) => server.id === settings.preferredServerId)
    ) {
      this.clearPreferredServer()
    }
    const builtinIds = new Set(BUILTIN_SPEEDTEST_SERVERS.map((server) => server.id))
    this.clearMachineReferences((serverId) => !builtinIds.has(serverId))
    this.writeSeedMarker()
    this.logger.info('speedtest.registry.reset', { servers: BUILTIN_SPEEDTEST_SERVERS.length })
    return { servers: BUILTIN_SPEEDTEST_SERVERS.length }
  }

  private clearMachineReferences(shouldClear: (serverId: string) => boolean): void {
    const rows = this.db.select().from(speedtestMachineDefaults).all()
    for (const row of rows) {
      const overrides = row.overrides as Partial<SpeedtestSettingsDTO>
      if (!overrides.preferredServerId || !shouldClear(overrides.preferredServerId)) continue
      const next = { ...overrides }
      delete next.preferredServerId
      if (next.serverSelection === 'manual') next.serverSelection = 'automatic'
      this.db
        .update(speedtestMachineDefaults)
        .set({ overrides: next, updatedAt: Date.now() })
        .where(eq(speedtestMachineDefaults.machineId, row.machineId))
        .run()
    }
  }

  private insertBuiltins(): number {
    const now = Date.now()
    let inserted = 0
    this.db.transaction((tx) => {
      for (const server of BUILTIN_SPEEDTEST_SERVERS) {
        const existing = tx
          .select({ id: speedtestServers.id })
          .from(speedtestServers)
          .where(eq(speedtestServers.id, server.id))
          .get()
        if (existing) continue
        tx.insert(speedtestServers)
          .values({
            id: server.id,
            name: server.name,
            provider: server.provider,
            host: server.host,
            portExpression: server.portExpression,
            transports: server.transports,
            country: server.country,
            city: server.city,
            region: server.region,
            capacityMbps: server.capacityMbps,
            ipVersions: server.ipVersions,
            directions: server.directions,
            maxDurationSeconds: server.maxDurationSeconds,
            maxStreams: server.maxStreams,
            maxBitrateMbps: server.maxBitrateMbps,
            priority: server.priority,
            enabled: server.enabled,
            classification: server.classification,
            documentationUrl: server.documentationUrl,
            notes: server.notes,
            builtin: true,
            createdAt: now,
            updatedAt: now,
          })
          .run()
        inserted += 1
      }
    })
    return inserted
  }

  private readSeedMarker(): string | null {
    const row = this.db
      .select({ value: appSettings.value })
      .from(appSettings)
      .where(eq(appSettings.key, REGISTRY_SEED_KEY))
      .get()
    return row ? String(row.value) : null
  }

  private writeSeedMarker(): void {
    this.db
      .insert(appSettings)
      .values({ key: REGISTRY_SEED_KEY, value: new Date().toISOString() })
      .onConflictDoNothing()
      .run()
  }
}
