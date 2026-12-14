import type { speedtestServers } from '@monitoring/database'
import type {
  SpeedtestDirection,
  SpeedtestServerClassification,
  SpeedtestServerDTO,
  SpeedtestServerInput,
  SpeedtestServerIpVersion,
  SpeedtestSettingsDTO,
  SpeedtestTransport,
} from '@monitoring/protocol'
import { parsePortExpression, SPEEDTEST_MAX_EXPANDED_PORTS_DEFAULT } from '@monitoring/protocol'
import { SpeedtestError } from '../speedtest-errors.ts'
import {
  blockedSpeedtestHostname,
  cloudMetadataAddress,
  validSpeedtestHost,
} from '../speedtest-validation.ts'
import {
  CLASSIFICATIONS,
  DIRECTION_MODES,
  DIRECTIONS,
  IP_VERSIONS,
  PROVIDERS,
  SELECTION_STRATEGIES,
  SERVER_IP_VERSIONS,
  TRANSPORTS,
} from './vocabulary.ts'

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

export function mapServerRow(row: typeof speedtestServers.$inferSelect): SpeedtestServerDTO {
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

export function normalizeServerInput(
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

export function sanitizeMachineOverrides(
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
