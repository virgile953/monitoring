import { lookup } from 'node:dns/promises'
import type { AppDatabase } from '@monitoring/database'
import {
  appSettings,
  machines,
  networkInterfaces,
  speedTests,
  speedtestMachineDefaults,
  speedtestServers,
} from '@monitoring/database'
import type {
  SpeedtestDirection,
  SpeedtestLaunchOverrides,
  SpeedtestMachineDefaultsDTO,
  SpeedtestServerCandidate,
  SpeedtestServerClassification,
  SpeedtestServerDTO,
  SpeedtestServerInput,
  SpeedtestServerIpVersion,
  SpeedtestSettingsDTO,
  SpeedtestTransport,
} from '@monitoring/protocol'
import {
  BUILTIN_SPEEDTEST_SERVERS,
  isSpeedtestActiveStatus,
  parsePortExpression,
  SPEEDTEST_DIRECTION_MODES,
  SPEEDTEST_IP_VERSIONS,
  SPEEDTEST_MAX_EXPANDED_PORTS_DEFAULT,
  SPEEDTEST_PORT_STRATEGIES,
  SPEEDTEST_PROVIDER_TYPES,
  SPEEDTEST_SERVER_CLASSIFICATIONS,
  SPEEDTEST_SERVER_IP_VERSIONS,
  SPEEDTEST_SERVER_SELECTION_STRATEGIES,
  SPEEDTEST_TRANSPORTS,
} from '@monitoring/protocol'
import { and, asc, desc, eq, gte, inArray, isNotNull } from 'drizzle-orm'
import type { Logger } from '../logger.ts'
import { getSettings, saveSettingsSection } from '../settings.ts'
import { SpeedtestError } from './speedtest-errors.ts'
import {
  blockedSpeedtestHostname,
  checkTargetAddress,
  checkTargetHostSyntax,
  cloudMetadataAddress,
  validCidrList,
  validSpeedtestHost,
} from './speedtest-validation.ts'

const REGISTRY_SEED_KEY = 'speedtest.registry.seeded'

export interface EffectiveSpeedtestConfig {
  settings: SpeedtestSettingsDTO
  provider: 'external-iperf3' | 'internal-http' | 'custom'
  customHost: string | null
  customPorts: number[] | null
  portExpression: string | null
  confirmHighBandwidth: boolean
}

export interface SpeedtestTrafficEstimate {
  bytes: number
  mbps: number
  directions: number
  secondsPerDirection: number
}

interface RankedServer {
  server: SpeedtestServerDTO
  score: number
  latencyMs: number | null
  lastSuccessAt: number | null
  recentFailures: number
  recentBusy: number
}

const COUNTRY_ALIASES: Record<string, string> = {
  france: 'FR',
  germany: 'DE',
  danemark: 'DK',
  denmark: 'DK',
  'united kingdom': 'GB',
  uk: 'GB',
}

const PROVIDERS = new Set<string>(SPEEDTEST_PROVIDER_TYPES)
const TRANSPORTS = new Set<string>(SPEEDTEST_TRANSPORTS)
const IP_VERSIONS = new Set<string>(SPEEDTEST_IP_VERSIONS)
const SERVER_IP_VERSIONS = new Set<string>(SPEEDTEST_SERVER_IP_VERSIONS)
const DIRECTIONS = new Set<string>(['download', 'upload'])
const DIRECTION_MODES = new Set<string>(SPEEDTEST_DIRECTION_MODES)
const SELECTION_STRATEGIES = new Set<string>(SPEEDTEST_SERVER_SELECTION_STRATEGIES)
const PORT_STRATEGIES = new Set<string>(SPEEDTEST_PORT_STRATEGIES)
const CLASSIFICATIONS = new Set<string>(SPEEDTEST_SERVER_CLASSIFICATIONS)

function requireString(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string')
    throw new SpeedtestError('invalid_configuration', `${field} is required`, 422)
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxLength) {
    throw new SpeedtestError(
      'invalid_configuration',
      `${field} must be 1-${maxLength} characters`,
      422,
    )
  }
  return trimmed
}

function optionalString(value: unknown, field: string, maxLength: number): string | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'string') {
    throw new SpeedtestError('invalid_configuration', `${field} must be text`, 422)
  }
  const trimmed = value.trim()
  if (trimmed.length > maxLength) {
    throw new SpeedtestError('invalid_configuration', `${field} is too long`, 422)
  }
  return trimmed || null
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') {
    throw new SpeedtestError('invalid_configuration', `${field} must be a boolean`, 422)
  }
  return value
}

function optionalInteger(
  value: unknown,
  field: string,
  minimum: number,
  maximum: number,
): number | null {
  if (value === null || value === undefined || value === '') return null
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new SpeedtestError(
      'invalid_configuration',
      `${field} must be a whole number between ${minimum} and ${maximum}`,
      422,
    )
  }
  return parsed
}

function requireInteger(value: unknown, field: string, minimum: number, maximum: number): number {
  const parsed = optionalInteger(value, field, minimum, maximum)
  if (parsed === null) {
    throw new SpeedtestError('invalid_configuration', `${field} is required`, 422)
  }
  return parsed
}

function stringArray<T extends string>(
  value: unknown,
  field: string,
  allowed: Set<string>,
  fallback?: readonly T[],
): T[] {
  const source = value === undefined || value === null ? fallback : value
  if (!Array.isArray(source) || !source.length) {
    throw new SpeedtestError('invalid_configuration', `${field} must be a non-empty list`, 422)
  }
  const result: T[] = []
  for (const entry of source) {
    if (typeof entry !== 'string' || !allowed.has(entry)) {
      throw new SpeedtestError('invalid_configuration', `${field} contains an invalid value`, 422)
    }
    if (!result.includes(entry as T)) result.push(entry as T)
  }
  return result
}

function validId(value: string): boolean {
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(value)
}

function mapServerRow(row: typeof speedtestServers.$inferSelect): SpeedtestServerDTO {
  const parsed = parsePortExpression(row.portExpression, SPEEDTEST_MAX_EXPANDED_PORTS_DEFAULT)
  return {
    id: row.id,
    name: row.name,
    provider: row.provider as SpeedtestServerDTO['provider'],
    host: row.host,
    portExpression: row.portExpression,
    ports: parsed.valid ? parsed.ports : [],
    transports: row.transports as SpeedtestTransport[],
    country: row.country,
    city: row.city,
    region: row.region,
    capacityMbps: row.capacityMbps,
    ipVersions: row.ipVersions as SpeedtestServerIpVersion[],
    directions: row.directions as SpeedtestDirection[],
    maxDurationSeconds: row.maxDurationSeconds,
    maxStreams: row.maxStreams,
    maxBitrateMbps: row.maxBitrateMbps,
    priority: row.priority,
    enabled: row.enabled,
    classification: row.classification as SpeedtestServerClassification,
    documentationUrl: row.documentationUrl,
    notes: row.notes,
    builtin: row.builtin,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function normalizeServerInput(
  input: SpeedtestServerInput,
  maxExpandedPorts: number,
): Omit<SpeedtestServerDTO, 'ports' | 'builtin' | 'createdAt' | 'updatedAt'> {
  if (typeof input !== 'object' || input === null) {
    throw new SpeedtestError('invalid_configuration', 'Server payload is required', 422)
  }
  const id = requireString(input.id, 'Server id', 64)
  if (!validId(id)) {
    throw new SpeedtestError(
      'invalid_configuration',
      'Server id must be lowercase letters, digits and dashes',
      422,
    )
  }
  const name = requireString(input.name, 'Server name', 120)
  if (!PROVIDERS.has(input.provider) || input.provider !== 'external-iperf3') {
    throw new SpeedtestError(
      'invalid_configuration',
      'The external server registry only accepts the external-iperf3 provider',
      422,
    )
  }
  const host = requireString(input.host, 'Hostname', 253)
  if (!validSpeedtestHost(host) || blockedSpeedtestHostname(host)) {
    throw new SpeedtestError('invalid_configuration', 'Hostname is not a valid iperf3 target', 422)
  }
  if (cloudMetadataAddress(host)) {
    throw new SpeedtestError(
      'invalid_configuration',
      'Cloud metadata endpoints are not allowed',
      422,
    )
  }
  const portExpression = requireString(input.portExpression, 'Port expression', 2048)
  const parsedPorts = parsePortExpression(portExpression, maxExpandedPorts)
  if (!parsedPorts.valid) {
    throw new SpeedtestError('invalid_configuration', parsedPorts.error ?? 'Invalid ports', 422)
  }
  const transports = stringArray<SpeedtestTransport>(input.transports, 'Transports', TRANSPORTS, [
    'tcp',
  ])
  if (transports.includes('udp') && !input.maxBitrateMbps) {
    throw new SpeedtestError(
      'invalid_configuration',
      'A UDP server requires an explicit maximum bitrate',
      422,
    )
  }
  const country = requireString(input.country, 'Country', 2).toUpperCase()
  if (!/^[A-Z]{2}$/.test(country)) {
    throw new SpeedtestError('invalid_configuration', 'Country must be a two-letter code', 422)
  }
  const city = optionalString(input.city, 'City', 120)
  const region = optionalString(input.region, 'Region', 120)
  const capacityMbps = optionalInteger(input.capacityMbps, 'Advertised capacity', 0, 1_000_000)
  const ipVersions = stringArray<SpeedtestServerIpVersion>(
    input.ipVersions,
    'IP versions',
    SERVER_IP_VERSIONS,
    ['4'],
  )
  if (ipVersions.length !== new Set(ipVersions).size) {
    throw new SpeedtestError('invalid_configuration', 'Duplicate IP version', 422)
  }
  const directions = stringArray<SpeedtestDirection>(input.directions, 'Directions', DIRECTIONS, [
    'download',
    'upload',
  ])
  const maxDurationSeconds = optionalInteger(input.maxDurationSeconds, 'Maximum duration', 1, 3600)
  const maxStreams = optionalInteger(input.maxStreams, 'Maximum streams', 1, 256)
  const maxBitrateMbps = optionalInteger(input.maxBitrateMbps, 'Maximum bitrate', 1, 1_000_000)
  const priority = requireInteger(input.priority, 'Priority', 0, 1_000_000)
  const enabled = requireBoolean(input.enabled, 'Enabled')
  if (!CLASSIFICATIONS.has(input.classification)) {
    throw new SpeedtestError('invalid_configuration', 'Invalid server classification', 422)
  }
  const documentationUrl = optionalString(input.documentationUrl, 'Documentation URL', 500)
  if (documentationUrl) {
    let parsed: URL
    try {
      parsed = new URL(documentationUrl)
    } catch {
      throw new SpeedtestError('invalid_configuration', 'Documentation URL is invalid', 422)
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new SpeedtestError(
        'invalid_configuration',
        'Documentation URL must use http or https',
        422,
      )
    }
  }
  const notes = optionalString(input.notes, 'Notes', 2000)
  return {
    id,
    name,
    provider: 'external-iperf3',
    host,
    portExpression,
    transports,
    country,
    city,
    region,
    capacityMbps,
    ipVersions,
    directions,
    maxDurationSeconds,
    maxStreams,
    maxBitrateMbps,
    priority,
    enabled,
    classification: input.classification,
    documentationUrl,
    notes,
  }
}

function sanitizeMachineOverrides(
  input: Record<string, unknown>,
  allowedServers: Set<string>,
): Partial<SpeedtestSettingsDTO> {
  const result: Partial<SpeedtestSettingsDTO> = {}
  const put = <K extends keyof SpeedtestSettingsDTO>(key: K, value: SpeedtestSettingsDTO[K]) => {
    result[key] = value
  }
  if (input.provider !== undefined) {
    if (!PROVIDERS.has(String(input.provider))) {
      throw new SpeedtestError('invalid_configuration', 'Invalid machine provider', 422)
    }
    put('provider', input.provider as SpeedtestSettingsDTO['provider'])
  }
  if (input.transport !== undefined) {
    if (!TRANSPORTS.has(String(input.transport))) {
      throw new SpeedtestError('invalid_configuration', 'Invalid machine transport', 422)
    }
    put('transport', input.transport as SpeedtestSettingsDTO['transport'])
  }
  if (input.serverSelection !== undefined) {
    if (!SELECTION_STRATEGIES.has(String(input.serverSelection))) {
      throw new SpeedtestError('invalid_configuration', 'Invalid machine server selection', 422)
    }
    put('serverSelection', input.serverSelection as SpeedtestSettingsDTO['serverSelection'])
  }
  if (input.preferredServerId !== undefined) {
    const value = optionalString(input.preferredServerId, 'Preferred server', 64)
    if (value && !allowedServers.has(value)) {
      throw new SpeedtestError('invalid_configuration', 'Unknown preferred server', 422)
    }
    put('preferredServerId', value)
  }
  if (input.direction !== undefined) {
    if (!DIRECTION_MODES.has(String(input.direction))) {
      throw new SpeedtestError('invalid_configuration', 'Invalid test direction', 422)
    }
    put('direction', input.direction as SpeedtestSettingsDTO['direction'])
  }
  for (const [key, maximum] of [
    ['downloadDurationSeconds', 60],
    ['uploadDurationSeconds', 60],
    ['streams', 256],
    ['reportingIntervalMs', 5000],
    ['connectionTimeoutMs', 30000],
    ['maxEstimatedTrafficBytes', 10 ** 15],
  ] as const) {
    if (input[key] !== undefined) {
      const value = requireInteger(input[key], key, 1, maximum)
      put(key, value as never)
    }
  }
  if (input.warmupSeconds !== undefined) {
    put('warmupSeconds', requireInteger(input.warmupSeconds, 'Warm-up', 0, 60))
  }
  if (input.ipVersion !== undefined) {
    if (!IP_VERSIONS.has(String(input.ipVersion))) {
      throw new SpeedtestError('invalid_configuration', 'Invalid IP version', 422)
    }
    put('ipVersion', input.ipVersion as SpeedtestSettingsDTO['ipVersion'])
  }
  if (input.interfaceName !== undefined) {
    put('interfaceName', optionalString(input.interfaceName, 'Interface name', 64))
  }
  if (input.maxAggregateBitrateMbps !== undefined) {
    put(
      'maxAggregateBitrateMbps',
      optionalInteger(input.maxAggregateBitrateMbps, 'Maximum aggregate bitrate', 1, 1_000_000),
    )
  }
  if (input.retry !== undefined) {
    throw new SpeedtestError(
      'invalid_configuration',
      'Retry policy is global; per-machine defaults cannot override it',
      422,
    )
  }
  return result
}

export class SpeedtestSettingsService {
  constructor(
    private readonly db: AppDatabase,
    private readonly logger: Logger,
  ) {}

  /** Idempotent factory seeding. A marker prevents recreating deleted entries. */
  seed(): void {
    if (this.readSeedMarker()) return
    const inserted = this.insertBuiltins()
    this.writeSeedMarker()
    this.logger.info('speedtest.registry.seeded', { servers: inserted })
  }

  global(): SpeedtestSettingsDTO {
    return getSettings(this.db).speedtest
  }

  saveGlobal(patch: Partial<SpeedtestSettingsDTO>, actor: string | null): SpeedtestSettingsDTO {
    const current = this.global()
    const merged: SpeedtestSettingsDTO = {
      ...current,
      ...patch,
      retry: { ...current.retry, ...(patch.retry ?? {}) },
    }
    merged.preferredServerId = merged.preferredServerId || null
    merged.downloadDurationSeconds = Math.min(
      merged.downloadDurationSeconds,
      merged.maxDurationSeconds,
    )
    merged.uploadDurationSeconds = Math.min(merged.uploadDurationSeconds, merged.maxDurationSeconds)
    merged.streams = Math.min(merged.streams, merged.maxStreams)
    merged.warmupSeconds = Math.max(
      0,
      Math.min(
        merged.warmupSeconds,
        Math.max(0, Math.min(merged.downloadDurationSeconds, merged.uploadDurationSeconds) - 1),
      ),
    )
    merged.retry.minRetryDelayMs = Math.max(0, merged.retry.minRetryDelayMs)
    merged.retry.maxRetryDelayMs = Math.max(
      merged.retry.minRetryDelayMs,
      merged.retry.maxRetryDelayMs,
    )
    this.validateSettings(merged)
    this.ensurePreferredServer(merged.preferredServerId)
    const saved = saveSettingsSection(this.db, 'speedtest', merged, actor)
    this.logger.info('speedtest.settings.updated', {
      actor,
      fields: Object.keys(patch),
    })
    return saved
  }

  listServers(): SpeedtestServerDTO[] {
    return this.db
      .select()
      .from(speedtestServers)
      .orderBy(asc(speedtestServers.priority), asc(speedtestServers.name))
      .all()
      .map(mapServerRow)
  }

  server(id: string): SpeedtestServerDTO {
    const row = this.db.select().from(speedtestServers).where(eq(speedtestServers.id, id)).get()
    if (!row) throw new SpeedtestError('server_not_found', 'Speedtest server not found', 404)
    return mapServerRow(row)
  }

  createServer(input: SpeedtestServerInput): SpeedtestServerDTO {
    const normalized = normalizeServerInput(input, this.global().maxExpandedPorts)
    const existing = this.db
      .select({ id: speedtestServers.id })
      .from(speedtestServers)
      .where(eq(speedtestServers.id, normalized.id))
      .get()
    if (existing) {
      throw new SpeedtestError('server_exists', 'A server with this id already exists', 409)
    }
    const now = Date.now()
    this.db
      .insert(speedtestServers)
      .values({ ...normalized, builtin: false, createdAt: now, updatedAt: now })
      .run()
    this.logger.info('speedtest.server.created', { serverId: normalized.id })
    return this.server(normalized.id)
  }

  updateServer(id: string, input: SpeedtestServerInput): SpeedtestServerDTO {
    const existing = this.db
      .select()
      .from(speedtestServers)
      .where(eq(speedtestServers.id, id))
      .get()
    if (!existing) throw new SpeedtestError('server_not_found', 'Speedtest server not found', 404)
    const normalized = normalizeServerInput({ ...input, id }, this.global().maxExpandedPorts)
    this.db
      .update(speedtestServers)
      .set({ ...normalized, updatedAt: Date.now() })
      .where(eq(speedtestServers.id, id))
      .run()
    this.logger.info('speedtest.server.updated', { serverId: id })
    return this.server(id)
  }

  deleteServer(id: string): void {
    const existing = this.db
      .select({ id: speedtestServers.id })
      .from(speedtestServers)
      .where(eq(speedtestServers.id, id))
      .get()
    if (!existing) throw new SpeedtestError('server_not_found', 'Speedtest server not found', 404)
    this.db.delete(speedtestServers).where(eq(speedtestServers.id, id)).run()
    const settings = this.global()
    if (settings.preferredServerId === id) {
      saveSettingsSection(this.db, 'speedtest', { ...settings, preferredServerId: null }, null)
    }
    const machineRows = this.db.select().from(speedtestMachineDefaults).all()
    for (const row of machineRows) {
      const overrides = row.overrides as Partial<SpeedtestSettingsDTO>
      if (overrides.preferredServerId !== id) continue
      const next = { ...overrides }
      delete next.preferredServerId
      if (next.serverSelection === 'manual') next.serverSelection = 'automatic'
      this.db
        .update(speedtestMachineDefaults)
        .set({ overrides: next, updatedAt: Date.now() })
        .where(eq(speedtestMachineDefaults.machineId, row.machineId))
        .run()
    }
    this.logger.info('speedtest.server.deleted', { serverId: id })
  }

  duplicateServer(id: string): SpeedtestServerDTO {
    const source = this.server(id)
    let suffix = 1
    let nextId = `${source.id}-copy`
    while (
      this.db
        .select({ id: speedtestServers.id })
        .from(speedtestServers)
        .where(eq(speedtestServers.id, nextId))
        .get()
    ) {
      suffix += 1
      nextId = `${source.id}-copy-${suffix}`
    }
    const maxPriority = this.db
      .select({ priority: speedtestServers.priority })
      .from(speedtestServers)
      .orderBy(desc(speedtestServers.priority))
      .limit(1)
      .get()
    return this.createServer({
      ...source,
      id: nextId,
      name: `${source.name} (copy)`,
      priority: (maxPriority?.priority ?? source.priority) + 10,
    })
  }

  setEnabled(id: string, enabled: boolean): SpeedtestServerDTO {
    this.server(id)
    this.db
      .update(speedtestServers)
      .set({ enabled, updatedAt: Date.now() })
      .where(eq(speedtestServers.id, id))
      .run()
    this.logger.info('speedtest.server.enabled', { serverId: id, enabled })
    return this.server(id)
  }

  reorder(ids: string[]): SpeedtestServerDTO[] {
    if (!Array.isArray(ids) || !ids.length) {
      throw new SpeedtestError('invalid_configuration', 'A server order is required', 422)
    }
    if (new Set(ids).size !== ids.length) {
      throw new SpeedtestError('invalid_configuration', 'Duplicate server id in order', 422)
    }
    const existing = this.listServers()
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
    return this.listServers()
  }

  restoreBuiltins(): { inserted: number } {
    const inserted = this.insertBuiltins()
    this.logger.info('speedtest.registry.restored', { inserted })
    return { inserted }
  }

  resetRegistry(): { servers: number } {
    this.db.delete(speedtestServers).run()
    this.insertBuiltins()
    const settings = this.global()
    if (
      settings.preferredServerId &&
      !BUILTIN_SPEEDTEST_SERVERS.some((server) => server.id === settings.preferredServerId)
    ) {
      saveSettingsSection(this.db, 'speedtest', { ...settings, preferredServerId: null }, null)
    }
    const builtinIds = new Set(BUILTIN_SPEEDTEST_SERVERS.map((server) => server.id))
    const machineRows = this.db.select().from(speedtestMachineDefaults).all()
    for (const row of machineRows) {
      const overrides = row.overrides as Partial<SpeedtestSettingsDTO>
      if (!overrides.preferredServerId || builtinIds.has(overrides.preferredServerId)) continue
      const next = { ...overrides }
      delete next.preferredServerId
      if (next.serverSelection === 'manual') next.serverSelection = 'automatic'
      this.db
        .update(speedtestMachineDefaults)
        .set({ overrides: next, updatedAt: Date.now() })
        .where(eq(speedtestMachineDefaults.machineId, row.machineId))
        .run()
    }
    this.writeSeedMarker()
    this.logger.info('speedtest.registry.reset', { servers: BUILTIN_SPEEDTEST_SERVERS.length })
    return { servers: BUILTIN_SPEEDTEST_SERVERS.length }
  }

  machineDefaults(machineId: string): SpeedtestMachineDefaultsDTO {
    this.requireMachine(machineId)
    const row = this.db
      .select()
      .from(speedtestMachineDefaults)
      .where(eq(speedtestMachineDefaults.machineId, machineId))
      .get()
    return {
      machineId,
      overrides: (row?.overrides ?? {}) as Partial<SpeedtestSettingsDTO>,
      updatedAt: row?.updatedAt ?? null,
      updatedBy: row?.updatedBy ?? null,
    }
  }

  saveMachineDefaults(
    machineId: string,
    overrides: Record<string, unknown>,
    actor: string | null,
  ): SpeedtestMachineDefaultsDTO {
    this.requireMachine(machineId)
    const allowedServers = new Set(this.listServers().map((server) => server.id))
    const sanitized = sanitizeMachineOverrides(overrides, allowedServers)
    const global = this.global()
    const effectiveTransport = sanitized.transport ?? global.transport
    const effectiveBitrate =
      sanitized.maxAggregateBitrateMbps === undefined
        ? global.maxAggregateBitrateMbps
        : sanitized.maxAggregateBitrateMbps
    if (effectiveTransport === 'udp' && effectiveBitrate === null) {
      throw new SpeedtestError(
        'invalid_configuration',
        'UDP requires an explicit maximum aggregate bitrate',
        422,
      )
    }
    this.db
      .insert(speedtestMachineDefaults)
      .values({
        machineId,
        overrides: sanitized,
        updatedAt: Date.now(),
        updatedBy: actor,
      })
      .onConflictDoUpdate({
        target: speedtestMachineDefaults.machineId,
        set: { overrides: sanitized, updatedAt: Date.now(), updatedBy: actor },
      })
      .run()
    this.logger.info('speedtest.machine_defaults.updated', { machineId, actor })
    return this.machineDefaults(machineId)
  }

  effective(machineId: string, launch: SpeedtestLaunchOverrides = {}): EffectiveSpeedtestConfig {
    this.requireMachine(machineId)
    const global = this.global()
    const machine = this.machineDefaults(machineId).overrides
    let provider: string = String(launch.provider ?? machine.provider ?? global.provider)
    let selectedServerId =
      launch.preferredServerId ?? machine.preferredServerId ?? global.preferredServerId
    let customHost = launch.host?.trim() ?? null
    let portExpression: string | null = null
    let legacyManual = false

    if (launch.mode === 'http') provider = 'internal-http'
    // Legacy callers passed a registry id (or "custom"/"monitoring-server") in `provider`.
    if (!PROVIDERS.has(provider as string) && provider !== 'custom') {
      if (provider === 'monitoring-server') {
        provider = 'internal-http'
      } else if (provider === 'custom') {
        provider = 'custom'
      } else if (this.serverExists(provider as string)) {
        selectedServerId = provider as string
        provider = 'external-iperf3'
        legacyManual = true
      } else {
        throw new SpeedtestError('invalid_provider', 'Unknown speedtest provider', 422)
      }
    }
    if (provider === 'custom' && !customHost) {
      customHost = null
    }

    if (provider !== 'external-iperf3' && provider !== 'internal-http' && provider !== 'custom') {
      throw new SpeedtestError('invalid_provider', 'Unknown speedtest provider', 422)
    }
    const merged = this.mergeSettings(
      global,
      machine,
      launch,
      provider as EffectiveSpeedtestConfig['provider'],
      selectedServerId,
    )
    if (legacyManual) {
      merged.serverSelection = 'manual'
      merged.preferredServerId = selectedServerId
    }
    if (provider === 'custom') {
      merged.serverSelection = 'automatic'
      merged.preferredServerId = null
    }
    if (launch.portExpression !== undefined) {
      portExpression = launch.portExpression
    } else if (launch.port !== undefined) {
      portExpression = String(launch.port)
    }
    let customPorts: number[] | null = null
    if (provider === 'custom') {
      if (!merged.allowCustomTargets) {
        throw new SpeedtestError('custom_disabled', 'Custom speedtest targets are disabled', 403)
      }
      if (!customHost) {
        throw new SpeedtestError(
          'invalid_target',
          'Custom target requires a valid hostname or IP address',
          422,
        )
      }
      const policy = {
        allowPrivateTargets: merged.allowPrivateTargets,
        trustedPrivateCidrs: merged.trustedPrivateCidrs,
        classification: 'public' as const,
      }
      const hostError = checkTargetHostSyntax(customHost, policy)
      if (hostError) throw new SpeedtestError('invalid_target', hostError, 422)
      const expression = portExpression ?? String(SPEEDTEST_DEFAULT_CUSTOM_PORT)
      const parsed = parsePortExpression(expression, merged.maxExpandedPorts)
      if (!parsed.valid) {
        throw new SpeedtestError('invalid_target', parsed.error ?? 'Invalid custom ports', 422)
      }
      portExpression = expression
      customPorts = parsed.ports
    } else if (portExpression) {
      const parsed = parsePortExpression(portExpression, merged.maxExpandedPorts)
      if (!parsed.valid) {
        throw new SpeedtestError('invalid_port', parsed.error ?? 'Invalid port expression', 422)
      }
    }

    this.validateSettings(merged)
    return {
      settings: merged,
      provider: provider as EffectiveSpeedtestConfig['provider'],
      customHost,
      customPorts,
      portExpression,
      confirmHighBandwidth: launch.confirmHighBandwidth === true,
    }
  }

  /**
   * Orders eligible registry servers using priority, advertised capacity,
   * machine interface speed, region, prior success and recent busy/failures.
   */
  candidates(machineId: string, effective: EffectiveSpeedtestConfig): SpeedtestServerCandidate[] {
    const settings = effective.settings
    if (effective.provider === 'internal-http') return []
    if (effective.provider === 'custom') {
      return [
        {
          serverId: 'custom',
          name: 'Custom server',
          host: effective.customHost ?? '',
          transport: settings.transport,
          ports: effective.customPorts ?? [SPEEDTEST_DEFAULT_CUSTOM_PORT],
          maxDurationSeconds: settings.maxDurationSeconds,
          maxStreams: settings.maxStreams,
          maxBitrateMbps: settings.maxAggregateBitrateMbps,
          capacityMbps: null,
          country: null,
          region: null,
          directions: ['download', 'upload'],
        },
      ]
    }
    const all = this.listServers()
    const interfaceSpeed = this.machineInterfaceSpeed(machineId, settings.interfaceName)
    const stats = this.recentStats(all.map((server) => server.id))
    const ranked: RankedServer[] = []
    for (const server of all) {
      const reason = this.ineligibleReason(server, settings)
      if (reason) continue
      const stat = stats.get(server.id)
      const score = this.automaticScore(server, settings, interfaceSpeed, stat)
      ranked.push({
        server,
        score,
        latencyMs: stat?.latencyMs ?? null,
        lastSuccessAt: stat?.lastSuccessAt ?? null,
        recentFailures: stat?.recentFailures ?? 0,
        recentBusy: stat?.recentBusy ?? 0,
      })
    }
    if (!ranked.length) {
      throw new SpeedtestError(
        'no_eligible_server',
        'No enabled speedtest server matches the selected transport, IP version, direction and private-target policy',
        422,
      )
    }
    const automatic = [...ranked].sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score
      if (left.server.priority !== right.server.priority) {
        return left.server.priority - right.server.priority
      }
      return left.server.name.localeCompare(right.server.name)
    })

    let ordered = automatic
    const preferredId = settings.preferredServerId
    if (settings.serverSelection === 'manual') {
      if (!preferredId) {
        throw new SpeedtestError(
          'server_required',
          'Manual server selection requires a preferred server',
          422,
        )
      }
      const preferred = automatic.find((entry) => entry.server.id === preferredId)
      if (!preferred) {
        throw new SpeedtestError(
          'server_ineligible',
          'The preferred server is disabled or incompatible with this transport, IP version or direction',
          422,
        )
      }
      ordered = settings.manualServerFallback
        ? [preferred, ...automatic.filter((entry) => entry.server.id !== preferredId)]
        : [preferred]
    } else if (settings.serverSelection === 'highest-capacity') {
      ordered = [...ranked].sort(
        (left, right) =>
          (right.server.capacityMbps ?? 0) - (left.server.capacityMbps ?? 0) ||
          left.server.priority - right.server.priority,
      )
    } else if (settings.serverSelection === 'lowest-latency') {
      ordered = [...ranked].sort((left, right) => {
        const leftLatency = left.latencyMs ?? Number.POSITIVE_INFINITY
        const rightLatency = right.latencyMs ?? Number.POSITIVE_INFINITY
        if (leftLatency !== rightLatency) return leftLatency - rightLatency
        return left.server.priority - right.server.priority
      })
    } else if (settings.serverSelection === 'last-successful') {
      ordered = [...ranked].sort((left, right) => {
        const leftAt = left.lastSuccessAt ?? 0
        const rightAt = right.lastSuccessAt ?? 0
        if (rightAt !== leftAt) return rightAt - leftAt
        return right.score - left.score
      })
    }

    const limit = Math.max(1, Math.min(settings.maxServersAttempted, ordered.length))
    const selected = ordered.slice(0, limit)
    if (!settings.serverFallbackEnabled) selected.splice(1)
    return selected.map((entry) => this.serverCandidate(entry.server, settings))
  }

  estimateTraffic(
    machineId: string,
    effective: EffectiveSpeedtestConfig,
    candidates: SpeedtestServerCandidate[],
  ): SpeedtestTrafficEstimate {
    const settings = effective.settings
    const interfaceSpeed = this.machineInterfaceSpeed(machineId, settings.interfaceName)
    let capacity = 0
    for (const candidate of candidates) {
      const bounded = Math.min(
        candidate.capacityMbps && candidate.capacityMbps > 0
          ? candidate.capacityMbps
          : Number.POSITIVE_INFINITY,
        interfaceSpeed ?? Number.POSITIVE_INFINITY,
        settings.maxAggregateBitrateMbps ?? Number.POSITIVE_INFINITY,
        candidate.maxBitrateMbps ?? Number.POSITIVE_INFINITY,
      )
      const value = Number.isFinite(bounded) ? bounded : 1000
      capacity = Math.max(capacity, value)
    }
    if (effective.provider === 'internal-http') capacity = 1000
    if (capacity <= 0) capacity = 1000
    const directions = settings.direction === 'both' ? 2 : settings.direction === 'download' ? 1 : 1
    const downSeconds =
      settings.direction === 'upload'
        ? 0
        : settings.downloadDurationSeconds + settings.warmupSeconds
    const upSeconds =
      settings.direction === 'download'
        ? 0
        : settings.uploadDurationSeconds + settings.warmupSeconds
    const secondsPerDirection = Math.max(downSeconds, upSeconds)
    const bytes = Math.round((capacity * 1_000_000 * (downSeconds + upSeconds)) / 8)
    return { bytes, mbps: capacity, directions, secondsPerDirection }
  }

  assertStartAllowed(input: {
    machineId: string
    settings: SpeedtestSettingsDTO
    estimate: SpeedtestTrafficEstimate
    confirmHighBandwidth: boolean
  }): void {
    const settings = input.settings
    if (input.estimate.bytes > settings.maxEstimatedTrafficBytes) {
      throw new SpeedtestError(
        'traffic_limit_reached',
        `Estimated traffic ${input.estimate.bytes} bytes exceeds the configured maximum of ${settings.maxEstimatedTrafficBytes} bytes`,
        422,
      )
    }
    if (
      input.estimate.bytes > settings.highBandwidthThresholdBytes &&
      !input.confirmHighBandwidth
    ) {
      throw new SpeedtestError(
        'confirmation_required',
        `This test is estimated to transfer ${input.estimate.bytes} bytes; confirm the high-bandwidth test to continue`,
        422,
      )
    }
    const active = this.db
      .select({
        id: speedTests.id,
        machineId: speedTests.machineId,
        status: speedTests.status,
      })
      .from(speedTests)
      .all()
      .filter((row) => isSpeedtestActiveStatus(row.status))
    if (
      active.length >= settings.maxConcurrentTests &&
      !active.some((row) => row.machineId === input.machineId)
    ) {
      throw new SpeedtestError(
        'concurrency_limit',
        `At most ${settings.maxConcurrentTests} speedtests may run at once`,
        429,
      )
    }
    const last = this.db
      .select({ finishedAt: speedTests.finishedAt })
      .from(speedTests)
      .where(eq(speedTests.machineId, input.machineId))
      .orderBy(desc(speedTests.finishedAt))
      .limit(1)
      .get()
    if (last?.finishedAt && Date.now() - last.finishedAt < settings.minCooldownSeconds * 1000) {
      throw new SpeedtestError(
        'cooldown',
        `Wait ${settings.minCooldownSeconds} seconds between tests on this machine`,
        429,
      )
    }
    if (settings.dailyTrafficBudgetBytes !== null) {
      const startOfDay = new Date()
      startOfDay.setHours(0, 0, 0, 0)
      const used = this.db
        .select({ bytes: speedTests.bytesTransferred })
        .from(speedTests)
        .where(gte(speedTests.createdAt, startOfDay.getTime()))
        .all()
        .reduce((total, row) => total + row.bytes, 0)
      if (used + input.estimate.bytes > settings.dailyTrafficBudgetBytes) {
        throw new SpeedtestError(
          'traffic_limit_reached',
          'The daily speedtest traffic budget would be exceeded',
          429,
        )
      }
    }
  }

  /**
   * DNS lookup performed by the backend before a custom test starts. The Go
   * agent resolves again at execution time to defeat DNS rebinding.
   */
  async assertResolvedTargetPolicy(
    host: string,
    policy: { allowPrivateTargets: boolean; trustedPrivateCidrs: string[] },
  ): Promise<void> {
    if (isIpAddress(host)) {
      const error = checkTargetAddress(host, policy)
      if (error) throw new SpeedtestError('invalid_target', error, 422)
      return
    }
    let addresses: Array<{ address: string }>
    try {
      addresses = await lookup(host, { all: true, verbatim: true })
    } catch {
      throw new SpeedtestError('invalid_target', `Unable to resolve ${host}`, 422)
    }
    if (!addresses.length) {
      throw new SpeedtestError('invalid_target', `Unable to resolve ${host}`, 422)
    }
    for (const entry of addresses) {
      const error = checkTargetAddress(entry.address, policy)
      if (error) throw new SpeedtestError('invalid_target', error, 422)
    }
  }

  private mergeSettings(
    global: SpeedtestSettingsDTO,
    machine: Partial<SpeedtestSettingsDTO>,
    launch: SpeedtestLaunchOverrides,
    provider: EffectiveSpeedtestConfig['provider'],
    preferredServerId: string | null,
  ): SpeedtestSettingsDTO {
    const merged: SpeedtestSettingsDTO = {
      ...global,
      ...machine,
      ...pickLaunchSettings(launch),
      provider: provider === 'custom' ? 'external-iperf3' : provider,
      preferredServerId: preferredServerId ?? global.preferredServerId,
    }
    merged.downloadDurationSeconds = Math.max(
      1,
      Math.min(merged.downloadDurationSeconds, merged.maxDurationSeconds),
    )
    merged.uploadDurationSeconds = Math.max(
      1,
      Math.min(merged.uploadDurationSeconds, merged.maxDurationSeconds),
    )
    merged.streams = Math.max(1, Math.min(merged.streams, merged.maxStreams))
    merged.maxEstimatedTrafficBytes = Math.min(
      merged.maxEstimatedTrafficBytes,
      global.maxEstimatedTrafficBytes,
    )
    if (global.maxAggregateBitrateMbps !== null) {
      merged.maxAggregateBitrateMbps =
        merged.maxAggregateBitrateMbps === null
          ? global.maxAggregateBitrateMbps
          : Math.min(merged.maxAggregateBitrateMbps, global.maxAggregateBitrateMbps)
    }
    merged.warmupSeconds = Math.max(
      0,
      Math.min(
        merged.warmupSeconds,
        Math.max(0, Math.min(merged.downloadDurationSeconds, merged.uploadDurationSeconds) - 1),
      ),
    )
    merged.reportingIntervalMs = Math.max(100, Math.min(merged.reportingIntervalMs, 5000))
    merged.connectionTimeoutMs = Math.max(500, Math.min(merged.connectionTimeoutMs, 30000))
    merged.retry.maxPortAttempts = Math.max(1, Math.min(merged.retry.maxPortAttempts, 50))
    merged.retry.minRetryDelayMs = Math.max(0, Math.min(merged.retry.minRetryDelayMs, 10000))
    merged.retry.maxRetryDelayMs = Math.max(
      merged.retry.minRetryDelayMs,
      Math.min(merged.retry.maxRetryDelayMs, 10000),
    )
    merged.maxServersAttempted = Math.max(1, Math.min(merged.maxServersAttempted, 20))
    merged.selectionDeadlineMs = Math.max(1000, Math.min(merged.selectionDeadlineMs, 180000))
    return merged
  }

  private validateSettings(settings: SpeedtestSettingsDTO): void {
    if (!PROVIDERS.has(settings.provider)) {
      throw new SpeedtestError('invalid_configuration', 'Invalid default provider', 422)
    }
    if (!TRANSPORTS.has(settings.transport)) {
      throw new SpeedtestError('invalid_configuration', 'Invalid default transport', 422)
    }
    if (settings.transport === 'udp' && settings.maxAggregateBitrateMbps === null) {
      throw new SpeedtestError(
        'invalid_configuration',
        'UDP requires an explicit maximum aggregate bitrate; it never runs at best effort',
        422,
      )
    }
    if (!SELECTION_STRATEGIES.has(settings.serverSelection)) {
      throw new SpeedtestError('invalid_configuration', 'Invalid server selection strategy', 422)
    }
    if (
      settings.provider === 'external-iperf3' &&
      settings.serverSelection === 'manual' &&
      !settings.preferredServerId
    ) {
      throw new SpeedtestError(
        'invalid_configuration',
        'Manual server selection requires a preferred server',
        422,
      )
    }
    if (!PORT_STRATEGIES.has(settings.retry.portStrategy)) {
      throw new SpeedtestError('invalid_configuration', 'Invalid port strategy', 422)
    }
    if (!DIRECTION_MODES.has(settings.direction)) {
      throw new SpeedtestError('invalid_configuration', 'Invalid test direction', 422)
    }
    if (!IP_VERSIONS.has(settings.ipVersion)) {
      throw new SpeedtestError('invalid_configuration', 'Invalid IP version', 422)
    }
    if (
      !Number.isInteger(settings.downloadDurationSeconds) ||
      settings.downloadDurationSeconds < 1 ||
      settings.downloadDurationSeconds > 60 ||
      !Number.isInteger(settings.uploadDurationSeconds) ||
      settings.uploadDurationSeconds < 1 ||
      settings.uploadDurationSeconds > 60
    ) {
      throw new SpeedtestError('invalid_configuration', 'Invalid test duration', 422)
    }
    if (
      !Number.isInteger(settings.warmupSeconds) ||
      settings.warmupSeconds < 0 ||
      settings.warmupSeconds > 60
    ) {
      throw new SpeedtestError('invalid_configuration', 'Invalid warm-up duration', 422)
    }
    if (
      !Number.isInteger(settings.streams) ||
      settings.streams < 1 ||
      settings.streams > settings.maxStreams
    ) {
      throw new SpeedtestError('invalid_configuration', 'Invalid stream count', 422)
    }
    if (
      !Number.isInteger(settings.reportingIntervalMs) ||
      settings.reportingIntervalMs < 100 ||
      settings.reportingIntervalMs > 5000
    ) {
      throw new SpeedtestError('invalid_configuration', 'Invalid reporting interval', 422)
    }
    if (
      !Number.isInteger(settings.connectionTimeoutMs) ||
      settings.connectionTimeoutMs < 500 ||
      settings.connectionTimeoutMs > 30000
    ) {
      throw new SpeedtestError('invalid_configuration', 'Invalid connection timeout', 422)
    }
    if (
      !Number.isInteger(settings.retry.maxPortAttempts) ||
      settings.retry.maxPortAttempts < 1 ||
      settings.retry.maxPortAttempts > 50 ||
      !Number.isInteger(settings.retry.minRetryDelayMs) ||
      !Number.isInteger(settings.retry.maxRetryDelayMs) ||
      settings.retry.minRetryDelayMs < 0 ||
      settings.retry.maxRetryDelayMs < settings.retry.minRetryDelayMs ||
      settings.retry.maxRetryDelayMs > 10000
    ) {
      throw new SpeedtestError('invalid_configuration', 'Invalid retry policy', 422)
    }
    if (
      typeof settings.retry.onBusy !== 'boolean' ||
      typeof settings.retry.onRefused !== 'boolean' ||
      typeof settings.retry.onTimeout !== 'boolean'
    ) {
      throw new SpeedtestError('invalid_configuration', 'Invalid retry toggles', 422)
    }
    if (settings.maxDurationSeconds < 1 || settings.maxDurationSeconds > 60) {
      throw new SpeedtestError('invalid_configuration', 'Invalid maximum duration', 422)
    }
    if (settings.maxStreams < 1 || settings.maxStreams > 256) {
      throw new SpeedtestError('invalid_configuration', 'Invalid maximum streams', 422)
    }
    if (settings.maxEstimatedTrafficBytes < 1) {
      throw new SpeedtestError('invalid_configuration', 'Invalid maximum estimated traffic', 422)
    }
    if (settings.maxAggregateBitrateMbps !== null && settings.maxAggregateBitrateMbps < 1) {
      throw new SpeedtestError('invalid_configuration', 'Invalid maximum aggregate bitrate', 422)
    }
    if (settings.dailyTrafficBudgetBytes !== null && settings.dailyTrafficBudgetBytes < 1) {
      throw new SpeedtestError('invalid_configuration', 'Invalid daily traffic budget', 422)
    }
    if (
      !Number.isInteger(settings.maxServersAttempted) ||
      settings.maxServersAttempted < 1 ||
      settings.maxServersAttempted > 20
    ) {
      throw new SpeedtestError('invalid_configuration', 'Invalid maximum servers attempted', 422)
    }
    if (
      !Number.isInteger(settings.selectionDeadlineMs) ||
      settings.selectionDeadlineMs < 1000 ||
      settings.selectionDeadlineMs > 180000
    ) {
      throw new SpeedtestError('invalid_configuration', 'Invalid selection deadline', 422)
    }
    if (settings.maxConcurrentTests < 1 || settings.maxConcurrentTests > 50) {
      throw new SpeedtestError('invalid_configuration', 'Invalid maximum concurrent tests', 422)
    }
    if (settings.minCooldownSeconds < 0 || settings.minCooldownSeconds > 86_400) {
      throw new SpeedtestError('invalid_configuration', 'Invalid cooldown', 422)
    }
    if (
      settings.highBandwidthThresholdBytes < 0 ||
      settings.highBandwidthThresholdBytes > settings.maxEstimatedTrafficBytes
    ) {
      throw new SpeedtestError(
        'invalid_configuration',
        'The high-bandwidth threshold cannot exceed the maximum estimated traffic',
        422,
      )
    }
    if (settings.maxExpandedPorts < 1 || settings.maxExpandedPorts > 1024) {
      throw new SpeedtestError('invalid_configuration', 'Invalid maximum expanded ports', 422)
    }
    if (
      !Array.isArray(settings.trustedPrivateCidrs) ||
      !validCidrList(settings.trustedPrivateCidrs)
    ) {
      throw new SpeedtestError('invalid_configuration', 'Invalid trusted private CIDR list', 422)
    }
    for (const field of [
      'downloadDurationSeconds',
      'uploadDurationSeconds',
      'streams',
      'reportingIntervalMs',
      'connectionTimeoutMs',
      'maxServersAttempted',
      'selectionDeadlineMs',
      'retry',
    ] as const) {
      if (settings[field] === undefined || settings[field] === null) {
        throw new SpeedtestError('invalid_configuration', `Missing setting ${field}`, 422)
      }
    }
  }

  private ensurePreferredServer(id: string | null): void {
    if (!id) return
    if (!this.serverExists(id)) {
      throw new SpeedtestError('invalid_configuration', 'Unknown preferred server', 422)
    }
  }

  private serverExists(id: string): boolean {
    return Boolean(
      this.db
        .select({ id: speedtestServers.id })
        .from(speedtestServers)
        .where(eq(speedtestServers.id, id))
        .get(),
    )
  }

  private serverCandidate(
    server: SpeedtestServerDTO,
    settings: SpeedtestSettingsDTO,
  ): SpeedtestServerCandidate {
    const parsed = parsePortExpression(server.portExpression, settings.maxExpandedPorts)
    return {
      serverId: server.id,
      name: server.name,
      host: server.host,
      transport: settings.transport,
      ports: parsed.valid ? parsed.ports : [],
      maxDurationSeconds: server.maxDurationSeconds,
      maxStreams: server.maxStreams,
      maxBitrateMbps: server.maxBitrateMbps,
      capacityMbps: server.capacityMbps,
      country: server.country,
      region: server.region,
      directions: server.directions,
    }
  }

  private ineligibleReason(
    server: SpeedtestServerDTO,
    settings: SpeedtestSettingsDTO,
  ): string | null {
    if (!server.enabled) return 'disabled'
    if (!server.transports.includes(settings.transport)) return 'transport'
    if (
      settings.ipVersion !== 'auto' &&
      !server.ipVersions.includes(settings.ipVersion as SpeedtestServerIpVersion)
    ) {
      return 'ip-version'
    }
    if (settings.direction !== 'upload' && !server.directions.includes('download')) {
      return 'download-direction'
    }
    if (settings.direction !== 'download' && !server.directions.includes('upload')) {
      return 'upload-direction'
    }
    if (server.classification === 'trusted-private' && !settings.allowPrivateTargets) {
      return 'private-policy'
    }
    const parsed = parsePortExpression(server.portExpression, settings.maxExpandedPorts)
    if (!parsed.valid || !parsed.ports.length) return 'invalid-ports'
    return null
  }

  private automaticScore(
    server: SpeedtestServerDTO,
    settings: SpeedtestSettingsDTO,
    interfaceSpeed: number | null,
    stat:
      | {
          latencyMs: number | null
          lastSuccessAt: number | null
          recentFailures: number
          recentBusy: number
        }
      | undefined,
  ): number {
    let score = 100 - Math.min(server.priority, 1000) / 20
    score += Math.min((server.capacityMbps ?? 0) / 5000, 40)
    if (regionMatches(server, settings.preferredRegion)) score += 15
    if (interfaceSpeed !== null && (server.capacityMbps ?? 0) >= interfaceSpeed * 0.5) {
      score += 20
    } else if (interfaceSpeed !== null && (server.capacityMbps ?? 0) < interfaceSpeed * 0.1) {
      score -= 10
    }
    if (stat?.lastSuccessAt) score += 20
    score -= (stat?.recentFailures ?? 0) * 8
    score -= (stat?.recentBusy ?? 0) * 4
    return score
  }

  private machineInterfaceSpeed(machineId: string, interfaceName: string | null): number | null {
    const rows = this.db
      .select({ name: networkInterfaces.name, speedMbps: networkInterfaces.speedMbps })
      .from(networkInterfaces)
      .where(eq(networkInterfaces.machineId, machineId))
      .all()
    if (interfaceName) {
      const match = rows.find((row) => row.name === interfaceName)
      return match?.speedMbps ?? null
    }
    const speeds = rows
      .map((row) => row.speedMbps)
      .filter((value): value is number => typeof value === 'number' && value > 0)
    return speeds.length ? Math.max(...speeds) : null
  }

  private recentStats(serverIds: string[]): Map<
    string,
    {
      latencyMs: number | null
      lastSuccessAt: number | null
      recentFailures: number
      recentBusy: number
      lastSuccessServerAt: number | null
    }
  > {
    const stats = new Map<
      string,
      {
        latencyMs: number | null
        lastSuccessAt: number | null
        recentFailures: number
        recentBusy: number
        lastSuccessServerAt: number | null
      }
    >()
    if (!serverIds.length) return stats
    const since = Date.now() - 7 * 86_400_000
    const rows = this.db
      .select({
        serverId: speedTests.serverId,
        status: speedTests.status,
        errorCode: speedTests.errorCode,
        latencyMs: speedTests.latencyMs,
        finishedAt: speedTests.finishedAt,
        createdAt: speedTests.createdAt,
      })
      .from(speedTests)
      .where(
        and(
          isNotNull(speedTests.serverId),
          gte(speedTests.createdAt, since),
          inArray(speedTests.serverId, serverIds),
        ),
      )
      .orderBy(desc(speedTests.createdAt))
      .limit(300)
      .all()
    for (const row of rows) {
      if (!row.serverId) continue
      const entry = stats.get(row.serverId) ?? {
        latencyMs: null,
        lastSuccessAt: null,
        recentFailures: 0,
        recentBusy: 0,
        lastSuccessServerAt: null,
      }
      if (entry.latencyMs === null && row.latencyMs !== null) entry.latencyMs = row.latencyMs
      if (row.status === 'completed') {
        const at = row.finishedAt ?? row.createdAt
        if (entry.lastSuccessAt === null || at > entry.lastSuccessAt) entry.lastSuccessAt = at
      } else if (row.status === 'failed' || row.status === 'timed_out') {
        entry.recentFailures += 1
        if (row.errorCode === 'SERVER_BUSY') entry.recentBusy += 1
      }
      stats.set(row.serverId, entry)
    }
    return stats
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

  private requireMachine(id: string) {
    const row = this.db.select().from(machines).where(eq(machines.id, id)).get()
    if (!row) throw new SpeedtestError('machine_not_found', 'Machine not found', 404)
    return row
  }
}

const SPEEDTEST_DEFAULT_CUSTOM_PORT = 5200

function pickLaunchSettings(launch: SpeedtestLaunchOverrides): Partial<SpeedtestSettingsDTO> {
  const result: Partial<SpeedtestSettingsDTO> = {}
  for (const key of [
    'transport',
    'serverSelection',
    'direction',
    'downloadDurationSeconds',
    'uploadDurationSeconds',
    'warmupSeconds',
    'streams',
    'reportingIntervalMs',
    'ipVersion',
    'interfaceName',
    'connectionTimeoutMs',
  ] as const) {
    if (launch[key] !== undefined) {
      ;(result as Record<string, unknown>)[key] = launch[key]
    }
  }
  if (launch.provider === 'external-iperf3' || launch.provider === 'internal-http') {
    result.provider = launch.provider
  }
  if (launch.serverSelection === 'manual' && launch.preferredServerId) {
    result.preferredServerId = launch.preferredServerId
  }
  return result
}

function regionMatches(
  server: Pick<SpeedtestServerDTO, 'country' | 'city' | 'region'>,
  preferredRegion: string,
): boolean {
  const wanted = preferredRegion.trim().toLowerCase()
  if (!wanted) return false
  const countryCode = COUNTRY_ALIASES[wanted] ?? wanted.toUpperCase()
  if (server.country.toUpperCase() === countryCode) return true
  const haystack = [server.city, server.region, server.country]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
  return haystack.includes(wanted)
}

function isIpAddress(host: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':')
}
