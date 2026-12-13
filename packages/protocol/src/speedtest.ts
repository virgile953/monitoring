import { z } from 'zod'

const NonNegativeFinite = z.number().finite().nonnegative()

export const SPEEDTEST_PHASES = [
  'queued',
  'selecting',
  'latency',
  'download',
  'upload',
  'complete',
  'failed',
  'cancelled',
  'timed_out',
  'cancel_requested',
] as const
export type SpeedtestPhase = (typeof SPEEDTEST_PHASES)[number]

export const SPEEDTEST_STATUSES = [
  'queued',
  'running',
  'cancel_requested',
  'completed',
  'failed',
  'cancelled',
  'timed_out',
] as const
export type SpeedtestStatus = (typeof SPEEDTEST_STATUSES)[number]

export const SPEEDTEST_TARGET_KINDS = ['monitoring-server', 'external-iperf3', 'custom'] as const
export type SpeedtestTargetKind = (typeof SPEEDTEST_TARGET_KINDS)[number]

export const SPEEDTEST_MODES = ['iperf3', 'http'] as const
export type SpeedtestMode = (typeof SPEEDTEST_MODES)[number]

/** Agent-reported phases. The terminal phases carry the final result. */
export const SPEEDTEST_AGENT_PHASES = [
  'selecting',
  'latency',
  'download',
  'upload',
  'complete',
  'failed',
  'cancelled',
  'timed_out',
] as const
export type SpeedtestAgentPhase = (typeof SPEEDTEST_AGENT_PHASES)[number]

// ---------------------------------------------------------------------------
// Provider, transport and strategy vocabulary
// ---------------------------------------------------------------------------

/** The provider is the test mechanism; the transport is how iperf3 speaks. */
export const SPEEDTEST_PROVIDER_TYPES = ['external-iperf3', 'internal-http'] as const
export type SpeedtestProviderType = (typeof SPEEDTEST_PROVIDER_TYPES)[number]

export const SPEEDTEST_TRANSPORTS = ['tcp', 'udp'] as const
export type SpeedtestTransport = (typeof SPEEDTEST_TRANSPORTS)[number]

export const SPEEDTEST_DIRECTIONS = ['download', 'upload'] as const
export type SpeedtestDirection = (typeof SPEEDTEST_DIRECTIONS)[number]

export const SPEEDTEST_DIRECTION_MODES = ['both', 'download', 'upload'] as const
export type SpeedtestDirectionMode = (typeof SPEEDTEST_DIRECTION_MODES)[number]

export const SPEEDTEST_IP_VERSIONS = ['auto', '4', '6'] as const
export type SpeedtestIpVersion = (typeof SPEEDTEST_IP_VERSIONS)[number]

export const SPEEDTEST_SERVER_IP_VERSIONS = ['4', '6'] as const
export type SpeedtestServerIpVersion = (typeof SPEEDTEST_SERVER_IP_VERSIONS)[number]

export const SPEEDTEST_SERVER_SELECTION_STRATEGIES = [
  'automatic',
  'manual',
  'highest-capacity',
  'lowest-latency',
  'last-successful',
] as const
export type SpeedtestSelectionStrategy = (typeof SPEEDTEST_SERVER_SELECTION_STRATEGIES)[number]

export const SPEEDTEST_PORT_STRATEGIES = [
  'randomized',
  'sequential',
  'round-robin',
  'last-successful-first',
] as const
export type SpeedtestPortStrategy = (typeof SPEEDTEST_PORT_STRATEGIES)[number]

export const SPEEDTEST_SERVER_CLASSIFICATIONS = ['public', 'trusted-private'] as const
export type SpeedtestServerClassification = (typeof SPEEDTEST_SERVER_CLASSIFICATIONS)[number]

export const SPEEDTEST_ERROR_CODES = [
  'SERVER_BUSY',
  'CONNECTION_REFUSED',
  'CONNECTION_TIMEOUT',
  'HOST_UNREACHABLE',
  'DNS_FAILURE',
  'PROTOCOL_MISMATCH',
  'AUTHENTICATION_REQUIRED',
  'SERVER_REJECTED_PARAMETERS',
  'IPERF3_NOT_INSTALLED',
  'UNSUPPORTED_IPERF3_VERSION',
  'INVALID_CONFIGURATION',
  'TRAFFIC_LIMIT_REACHED',
  'CANCELLED',
  'TEST_TIMEOUT',
  'UNKNOWN_ERROR',
] as const
export type SpeedtestErrorCode = (typeof SPEEDTEST_ERROR_CODES)[number]

/** Failures that justify trying another port on the same server. */
export const SPEEDTEST_RETRYABLE_PORT_CODES: readonly SpeedtestErrorCode[] = [
  'SERVER_BUSY',
  'CONNECTION_REFUSED',
  'CONNECTION_TIMEOUT',
]

/** Failures that justify moving to another server. */
export const SPEEDTEST_RETRYABLE_SERVER_CODES: readonly SpeedtestErrorCode[] = [
  'SERVER_BUSY',
  'CONNECTION_REFUSED',
  'CONNECTION_TIMEOUT',
  'HOST_UNREACHABLE',
  'DNS_FAILURE',
  'PROTOCOL_MISMATCH',
  'SERVER_REJECTED_PARAMETERS',
]

export const SPEEDTEST_ERROR_LABELS: Record<SpeedtestErrorCode, string> = {
  SERVER_BUSY: 'Server busy',
  CONNECTION_REFUSED: 'Connection refused',
  CONNECTION_TIMEOUT: 'Connection timeout',
  HOST_UNREACHABLE: 'Host unreachable',
  DNS_FAILURE: 'DNS failure',
  PROTOCOL_MISMATCH: 'Protocol mismatch',
  AUTHENTICATION_REQUIRED: 'Authentication required',
  SERVER_REJECTED_PARAMETERS: 'Server rejected parameters',
  IPERF3_NOT_INSTALLED: 'iperf3 not installed',
  UNSUPPORTED_IPERF3_VERSION: 'Unsupported iperf3 version',
  INVALID_CONFIGURATION: 'Invalid configuration',
  TRAFFIC_LIMIT_REACHED: 'Traffic limit reached',
  CANCELLED: 'Cancelled',
  TEST_TIMEOUT: 'Test timeout',
  UNKNOWN_ERROR: 'Unknown error',
}

export function isSpeedtestErrorCode(value: unknown): value is SpeedtestErrorCode {
  return typeof value === 'string' && (SPEEDTEST_ERROR_CODES as readonly string[]).includes(value)
}

// ---------------------------------------------------------------------------
// Port expressions
// ---------------------------------------------------------------------------

export const SPEEDTEST_MAX_EXPANDED_PORTS_DEFAULT = 128
const PORT_EXPRESSION_MAX_LENGTH = 2048

export interface ParsedPortExpression {
  original: string
  valid: boolean
  /** Ports in first-seen order, deduplicated. */
  ports: number[]
  /** Compact, sorted display form such as "5200-5209,5215". */
  normalized: string
  count: number
  error: string | null
}

/**
 * Parses an iperf3 port expression shared by the backend, the web UI and the
 * Go agent: single ports, comma lists, inclusive ranges and whitespace.
 * Overlaps are deduplicated and the original ordering is preserved.
 */
export function parsePortExpression(
  expression: string,
  maxPorts: number = SPEEDTEST_MAX_EXPANDED_PORTS_DEFAULT,
): ParsedPortExpression {
  const original = typeof expression === 'string' ? expression : ''
  const trimmed = original.trim()
  const invalid = (error: string): ParsedPortExpression => ({
    original,
    valid: false,
    ports: [],
    normalized: '',
    count: 0,
    error,
  })
  if (!trimmed) return invalid('A port expression is required')
  if (trimmed.length > PORT_EXPRESSION_MAX_LENGTH) return invalid('Port expression is too long')
  if (!Number.isInteger(maxPorts) || maxPorts < 1) return invalid('Invalid maximum port count')

  const seen = new Set<number>()
  const ports: number[] = []
  const segments = trimmed.split(',')
  for (const rawSegment of segments) {
    const segment = rawSegment.trim()
    if (!segment) return invalid('Port expression contains an empty entry')
    const match = /^(\d{1,5})(?:\s*-\s*(\d{1,5}))?$/.exec(segment)
    if (!match) return invalid(`Invalid port expression segment "${segment}"`)
    const start = Number(match[1])
    const end = match[2] === undefined ? start : Number(match[2])
    if (!Number.isInteger(start) || !Number.isInteger(end)) {
      return invalid(`Invalid port expression segment "${segment}"`)
    }
    if (start < 1 || start > 65535 || end < 1 || end > 65535) {
      return invalid('Ports must be between 1 and 65535')
    }
    if (end < start) return invalid(`Reversed port range "${segment}"`)
    if (end - start + 1 > maxPorts) {
      return invalid(`Port expression expands to more than ${maxPorts} ports`)
    }
    for (let port = start; port <= end; port += 1) {
      if (seen.has(port)) continue
      seen.add(port)
      ports.push(port)
      if (ports.length > maxPorts) {
        return invalid(`Port expression expands to more than ${maxPorts} ports`)
      }
    }
  }
  if (!ports.length) return invalid('Port expression expands to no ports')
  return {
    original,
    valid: true,
    ports,
    normalized: normalizePortList(ports),
    count: ports.length,
    error: null,
  }
}

export function normalizePortList(ports: readonly number[]): string {
  const sorted = [...new Set(ports)].sort((left, right) => left - right)
  const ranges: string[] = []
  let index = 0
  while (index < sorted.length) {
    const start = sorted[index] as number
    let end = start
    while (index + 1 < sorted.length && (sorted[index + 1] as number) === end + 1) {
      index += 1
      end = sorted[index] as number
    }
    ranges.push(start === end ? String(start) : `${start}-${end}`)
    index += 1
  }
  return ranges.join(',')
}

// ---------------------------------------------------------------------------
// External server registry
// ---------------------------------------------------------------------------

export interface SpeedtestServerDTO {
  id: string
  name: string
  provider: SpeedtestProviderType
  host: string
  /** Original expression exactly as the administrator entered it. */
  portExpression: string
  /** Expanded, deduplicated and validated ports. */
  ports: number[]
  transports: SpeedtestTransport[]
  country: string
  city: string | null
  region: string | null
  /** Advertised capacity in Mbps. Null means the provider publishes none. */
  capacityMbps: number | null
  ipVersions: SpeedtestServerIpVersion[]
  directions: SpeedtestDirection[]
  maxDurationSeconds: number | null
  maxStreams: number | null
  maxBitrateMbps: number | null
  priority: number
  enabled: boolean
  classification: SpeedtestServerClassification
  documentationUrl: string | null
  notes: string | null
  builtin: boolean
  createdAt: number
  updatedAt: number
}

export type SpeedtestServerInput = Omit<
  SpeedtestServerDTO,
  'ports' | 'builtin' | 'createdAt' | 'updatedAt'
>

export interface SpeedtestServerCandidate {
  serverId: string
  name: string
  host: string
  transport: SpeedtestTransport
  ports: number[]
  maxDurationSeconds: number | null
  maxStreams: number | null
  maxBitrateMbps: number | null
  capacityMbps: number | null
  country: string | null
  region: string | null
  directions: SpeedtestDirection[]
}

export function formatSpeedtestCapacity(capacityMbps: number | null | undefined): string {
  if (capacityMbps === null || capacityMbps === undefined) return 'Unknown'
  if (capacityMbps >= 1000) {
    const value = capacityMbps / 1000
    return `${Number.isInteger(value) ? value : value.toFixed(1)} Gbps`
  }
  return `${capacityMbps} Mbps`
}

export function speedtestServerLocation(
  server: Pick<SpeedtestServerDTO, 'country' | 'city' | 'region'>,
): string {
  const parts = [server.city, server.region, server.country].filter((part): part is string =>
    Boolean(part?.trim()),
  )
  return parts.join(', ') || 'Unknown'
}

// ---------------------------------------------------------------------------
// Global settings and per-machine defaults
// ---------------------------------------------------------------------------

export interface SpeedtestRetrySettings {
  onBusy: boolean
  onRefused: boolean
  onTimeout: boolean
  portStrategy: SpeedtestPortStrategy
  maxPortAttempts: number
  minRetryDelayMs: number
  maxRetryDelayMs: number
}

export interface SpeedtestSettingsDTO {
  provider: SpeedtestProviderType
  transport: SpeedtestTransport
  serverSelection: SpeedtestSelectionStrategy
  preferredServerId: string | null
  preferredRegion: string
  direction: SpeedtestDirectionMode
  downloadDurationSeconds: number
  uploadDurationSeconds: number
  warmupSeconds: number
  streams: number
  reportingIntervalMs: number
  ipVersion: SpeedtestIpVersion
  interfaceName: string | null
  connectionTimeoutMs: number
  retry: SpeedtestRetrySettings
  serverFallbackEnabled: boolean
  maxServersAttempted: number
  selectionDeadlineMs: number
  /** Manual server selection still falls back to other servers when enabled. */
  manualServerFallback: boolean
  maxDurationSeconds: number
  maxStreams: number
  maxAggregateBitrateMbps: number | null
  maxEstimatedTrafficBytes: number
  dailyTrafficBudgetBytes: number | null
  maxConcurrentTests: number
  minCooldownSeconds: number
  highBandwidthThresholdBytes: number
  maxExpandedPorts: number
  allowCustomTargets: boolean
  allowPrivateTargets: boolean
  trustedPrivateCidrs: string[]
}

/** Machine overrides are partial; every absent field inherits the global value. */
export interface SpeedtestMachineDefaultsDTO {
  machineId: string
  overrides: Partial<SpeedtestSettingsDTO>
  updatedAt: number | null
  updatedBy: string | null
}

export type SpeedtestLaunchOverrides = Partial<
  Pick<
    SpeedtestSettingsDTO,
    | 'provider'
    | 'transport'
    | 'serverSelection'
    | 'preferredServerId'
    | 'direction'
    | 'downloadDurationSeconds'
    | 'uploadDurationSeconds'
    | 'warmupSeconds'
    | 'streams'
    | 'reportingIntervalMs'
    | 'ipVersion'
    | 'interfaceName'
    | 'connectionTimeoutMs'
  >
> & {
  portExpression?: string
  port?: number
  host?: string
  mode?: SpeedtestMode
  confirmHighBandwidth?: boolean
}

export const DEFAULT_SPEEDTEST_SETTINGS: SpeedtestSettingsDTO = {
  provider: 'external-iperf3',
  transport: 'tcp',
  serverSelection: 'automatic',
  preferredServerId: null,
  preferredRegion: 'France',
  direction: 'both',
  downloadDurationSeconds: 10,
  uploadDurationSeconds: 10,
  warmupSeconds: 2,
  streams: 4,
  reportingIntervalMs: 500,
  ipVersion: 'auto',
  interfaceName: null,
  connectionTimeoutMs: 3000,
  retry: {
    onBusy: true,
    onRefused: true,
    onTimeout: true,
    portStrategy: 'randomized',
    maxPortAttempts: 10,
    minRetryDelayMs: 250,
    maxRetryDelayMs: 1000,
  },
  serverFallbackEnabled: true,
  maxServersAttempted: 3,
  selectionDeadlineMs: 45_000,
  manualServerFallback: false,
  maxDurationSeconds: 30,
  maxStreams: 16,
  maxAggregateBitrateMbps: null,
  maxEstimatedTrafficBytes: 400 * 1024 ** 3,
  dailyTrafficBudgetBytes: null,
  maxConcurrentTests: 2,
  minCooldownSeconds: 0,
  highBandwidthThresholdBytes: 50 * 1024 ** 3,
  maxExpandedPorts: SPEEDTEST_MAX_EXPANDED_PORTS_DEFAULT,
  allowCustomTargets: true,
  allowPrivateTargets: false,
  trustedPrivateCidrs: [],
}

type BuiltinServerInput = Omit<
  SpeedtestServerDTO,
  'ports' | 'portExpression' | 'createdAt' | 'updatedAt' | 'provider' | 'builtin' | 'enabled'
> & { ports: string; enabled?: boolean }

const builtinServers = (entries: BuiltinServerInput[]): SpeedtestServerDTO[] =>
  entries.map((entry, index) => {
    const parsed = parsePortExpression(entry.ports, SPEEDTEST_MAX_EXPANDED_PORTS_DEFAULT)
    if (!parsed.valid) throw new Error(`Invalid built-in port expression for ${entry.id}`)
    return {
      ...entry,
      provider: 'external-iperf3',
      portExpression: entry.ports,
      ports: parsed.ports,
      enabled: entry.enabled ?? true,
      builtin: true,
      createdAt: 0,
      updatedAt: 0,
      priority: entry.priority || (index + 1) * 10,
    }
  })

/**
 * Factory registry. Seeding is idempotent and never runs again after the first
 * boot: deleting a built-in is permanent until an administrator explicitly
 * restores it. Advertised capacity is informational, not a guarantee.
 */
export const BUILTIN_SPEEDTEST_SERVERS: readonly SpeedtestServerDTO[] = builtinServers([
  {
    id: 'moji-idf',
    name: 'Moji',
    host: 'iperf3.moji.fr',
    ports: '5200-5240',
    transports: ['tcp'],
    country: 'FR',
    city: null,
    region: 'Paris region',
    capacityMbps: 100_000,
    ipVersions: ['4'],
    directions: ['download', 'upload'],
    maxDurationSeconds: null,
    maxStreams: null,
    maxBitrateMbps: null,
    priority: 10,
    classification: 'public',
    documentationUrl: 'https://iperf3.moji.fr',
    notes: 'Shared public iperf3 server. IPv6 is not advertised here.',
  },
  {
    id: 'scaleway-vitry',
    name: 'Scaleway IPv4',
    host: 'ping.online.net',
    ports: '5200-5209',
    transports: ['tcp'],
    country: 'FR',
    city: 'Vitry-sur-Seine',
    region: 'Île-de-France',
    capacityMbps: 100_000,
    ipVersions: ['4'],
    directions: ['download', 'upload'],
    maxDurationSeconds: null,
    maxStreams: null,
    maxBitrateMbps: null,
    priority: 20,
    classification: 'public',
    documentationUrl: 'https://ping.online.net',
    notes: 'Scaleway public iperf3 server, IPv4 endpoint.',
  },
  {
    id: 'scaleway-vitry-ipv6',
    name: 'Scaleway IPv6',
    host: 'ping6.online.net',
    ports: '5200-5209',
    transports: ['tcp'],
    country: 'FR',
    city: 'Vitry-sur-Seine',
    region: 'Île-de-France',
    capacityMbps: 100_000,
    ipVersions: ['6'],
    directions: ['download', 'upload'],
    maxDurationSeconds: null,
    maxStreams: null,
    maxBitrateMbps: null,
    priority: 30,
    classification: 'public',
    documentationUrl: 'https://ping.online.net',
    notes: 'IPv6-only endpoint. Only selectable with IP version automatic or IPv6.',
  },
  {
    id: 'milkywan-croissy',
    name: 'MilkyWan',
    host: 'speedtest.milkywan.fr',
    ports: '9200-9240',
    transports: ['tcp'],
    country: 'FR',
    city: 'Croissy-Beaubourg',
    region: 'Île-de-France',
    capacityMbps: 40_000,
    ipVersions: ['4'],
    directions: ['download', 'upload'],
    maxDurationSeconds: null,
    maxStreams: null,
    maxBitrateMbps: null,
    priority: 40,
    classification: 'public',
    documentationUrl: 'https://speedtest.milkywan.fr',
    notes: 'Shared public iperf3 server.',
  },
  {
    id: 'sapinet-nanterre',
    name: 'Sapinet',
    host: 'perf1.moji1.sapi.net',
    ports: '5200-5209',
    transports: ['tcp'],
    country: 'FR',
    city: 'Nanterre',
    region: 'Île-de-France',
    capacityMbps: 40_000,
    ipVersions: ['4'],
    directions: ['download', 'upload'],
    maxDurationSeconds: null,
    maxStreams: null,
    maxBitrateMbps: null,
    priority: 50,
    classification: 'public',
    documentationUrl: 'https://perf1.moji1.sapi.net',
    notes: 'Shared public iperf3 server.',
  },
  {
    id: 'wilhelm-tel',
    name: 'wilhelm.tel',
    host: 'speedtest.wtnet.de',
    ports: '5200-5209',
    transports: ['tcp'],
    country: 'DE',
    city: 'Norderstedt',
    region: 'Schleswig-Holstein',
    capacityMbps: 40_000,
    ipVersions: ['4'],
    directions: ['download', 'upload'],
    maxDurationSeconds: null,
    maxStreams: null,
    maxBitrateMbps: null,
    priority: 60,
    classification: 'public',
    documentationUrl: 'https://speedtest.wtnet.de',
    notes: 'Shared public iperf3 server outside France.',
  },
  {
    id: 'fiberby-copenhagen',
    name: 'Fiberby',
    host: 'speed2.fiberby.dk',
    ports: '9201-9240',
    transports: ['tcp'],
    country: 'DK',
    city: 'Copenhagen',
    region: 'Capital Region',
    capacityMbps: 25_000,
    ipVersions: ['4'],
    directions: ['download', 'upload'],
    maxDurationSeconds: null,
    maxStreams: null,
    maxBitrateMbps: null,
    priority: 70,
    classification: 'public',
    documentationUrl: 'https://speed2.fiberby.dk',
    notes: 'Shared public iperf3 server outside France.',
  },
  {
    id: 'bouygues-paris',
    name: 'Bouygues Telecom',
    host: 'bouygues.testdebit.info',
    ports: '9200-9240',
    transports: ['tcp'],
    country: 'FR',
    city: 'Paris',
    region: 'Île-de-France',
    capacityMbps: 10_000,
    ipVersions: ['4'],
    directions: ['download', 'upload'],
    maxDurationSeconds: null,
    maxStreams: null,
    maxBitrateMbps: null,
    priority: 80,
    classification: 'public',
    documentationUrl: 'https://bouygues.testdebit.info',
    notes: 'Shared public iperf3 server.',
  },
  {
    id: 'ovhcloud-roubaix',
    name: 'OVHcloud Roubaix',
    host: 'lil1-rbx.speedtest.network.ovh.net',
    ports: '5201',
    transports: ['tcp'],
    country: 'FR',
    city: 'Roubaix',
    region: 'Hauts-de-France',
    capacityMbps: null,
    ipVersions: ['4'],
    directions: ['download', 'upload'],
    maxDurationSeconds: null,
    maxStreams: null,
    maxBitrateMbps: null,
    priority: 90,
    classification: 'public',
    documentationUrl: 'https://speedtest.network.ovh.net',
    notes: 'Single published port. Advertised capacity is not published.',
  },
  {
    id: 'ovhcloud-gravelines',
    name: 'OVHcloud Gravelines',
    host: 'lil2-gra.speedtest.network.ovh.net',
    ports: '5201',
    transports: ['tcp'],
    country: 'FR',
    city: 'Gravelines',
    region: 'Hauts-de-France',
    capacityMbps: null,
    ipVersions: ['4'],
    directions: ['download', 'upload'],
    maxDurationSeconds: null,
    maxStreams: null,
    maxBitrateMbps: null,
    priority: 100,
    classification: 'public',
    documentationUrl: 'https://speedtest.network.ovh.net',
    notes: 'Single published port. Advertised capacity is not published.',
  },
  {
    id: 'ovhcloud-erith',
    name: 'OVHcloud Erith',
    host: 'lon1-eri.speedtest.network.ovh.net',
    ports: '5201',
    transports: ['tcp'],
    country: 'GB',
    city: 'Erith',
    region: 'Greater London',
    capacityMbps: null,
    ipVersions: ['4'],
    directions: ['download', 'upload'],
    maxDurationSeconds: null,
    maxStreams: null,
    maxBitrateMbps: null,
    priority: 110,
    classification: 'public',
    documentationUrl: 'https://speedtest.network.ovh.net',
    notes: 'Single published port. Advertised capacity is not published.',
  },
])

export const SPEEDTEST_BUILTIN_SERVER_IDS = [
  'moji-idf',
  'scaleway-vitry',
  'scaleway-vitry-ipv6',
  'milkywan-croissy',
  'sapinet-nanterre',
  'wilhelm-tel',
  'fiberby-copenhagen',
  'bouygues-paris',
  'ovhcloud-roubaix',
  'ovhcloud-gravelines',
  'ovhcloud-erith',
] as const

// ---------------------------------------------------------------------------
// Legacy provider catalog kept for older API clients and stored rows
// ---------------------------------------------------------------------------

export interface SpeedtestProvider {
  id: string
  provider: string
  location: string
  /** Human label shown in the dashboard, e.g. "Scaleway – Vitry". */
  displayName: string
  /** Advertised server capacity, e.g. "100 Gbps" or "Unspecified". */
  capacity: string
  host: string
  portMin: number
  portMax: number
  defaultPort: number
}

export const SPEEDTEST_PROVIDERS: readonly SpeedtestProvider[] = BUILTIN_SPEEDTEST_SERVERS.map(
  (server) => ({
    id: server.id,
    provider: server.name,
    location: server.region ?? server.country,
    displayName: server.name,
    capacity: formatSpeedtestCapacity(server.capacityMbps),
    host: server.host,
    portMin: Math.min(...server.ports),
    portMax: Math.max(...server.ports),
    defaultPort: server.ports[0] as number,
  }),
)

export const SPEEDTEST_SELECTABLE_PROVIDER_IDS = [
  ...SPEEDTEST_BUILTIN_SERVER_IDS,
  'custom',
] as const
export type SpeedtestSelectableProviderId = (typeof SPEEDTEST_SELECTABLE_PROVIDER_IDS)[number]

export const SPEEDTEST_PROVIDER_IDS = [
  ...SPEEDTEST_SELECTABLE_PROVIDER_IDS,
  // Internal legacy target used by the self-hosted HTTP transfer path.
  'monitoring-server',
] as const
export type SpeedtestProviderId = (typeof SPEEDTEST_PROVIDER_IDS)[number]

export const DEFAULT_SPEEDTEST_PROVIDER_ID: SpeedtestSelectableProviderId = 'scaleway-vitry'
export const DEFAULT_SPEEDTEST_HOST = 'ping.online.net'
export const DEFAULT_SPEEDTEST_PORT = 5200
export const DEFAULT_SPEEDTEST_SERVER_ID = 'moji-idf'
export const SPEEDTEST_DURATION_MIN_SECONDS = 3
export const SPEEDTEST_DURATION_MAX_SECONDS = 30
export const SPEEDTEST_DURATION_DEFAULT_SECONDS = 10

export function speedtestProvider(id: string): SpeedtestProvider | undefined {
  return SPEEDTEST_PROVIDERS.find((provider) => provider.id === id)
}

export function speedtestProviderLabel(id: string): string {
  if (id === 'custom') return 'Custom server'
  if (id === 'monitoring-server') return 'Monitoring server'
  if (id === 'external-iperf3') return 'External iPerf3'
  if (id === 'internal-http') return 'Internal HTTP'
  return speedtestProvider(id)?.displayName ?? id
}

export function speedtestTargetLabel(
  provider: string,
  host: string,
  port: number | string,
): string {
  return `${speedtestProviderLabel(provider)} · ${host}:${port}`
}

// ---------------------------------------------------------------------------
// Attempts, snapshots and progress messages
// ---------------------------------------------------------------------------

export interface SpeedtestAttempt {
  serverId: string
  serverName: string
  host: string
  port: number
  phase: 'selecting' | 'latency' | 'download' | 'upload'
  reason: string
  code: SpeedtestErrorCode | null
  at: number
  connected: boolean
}

export interface SpeedtestServerFallbackEvent {
  fromServerId: string
  fromServerName: string
  toServerId: string
  toServerName: string
  reason: string
  at: number
}

export interface SpeedtestConfigSnapshot {
  provider: SpeedtestProviderType
  transport: SpeedtestTransport
  serverSelection: SpeedtestSelectionStrategy
  preferredRegion: string
  serverId: string | null
  serverName: string | null
  serverHost: string | null
  portExpression: string | null
  country: string | null
  region: string | null
  capacityMbps: number | null
  candidates: SpeedtestServerCandidate[]
  direction: SpeedtestDirectionMode
  downloadDurationSeconds: number
  uploadDurationSeconds: number
  warmupSeconds: number
  streams: number
  reportingIntervalMs: number
  ipVersion: SpeedtestIpVersion
  interfaceName: string | null
  connectionTimeoutMs: number
  portStrategy: SpeedtestPortStrategy
  retry: SpeedtestRetrySettings
  serverFallbackEnabled: boolean
  maxServersAttempted: number
  selectionDeadlineMs: number
  maxDurationSeconds: number
  maxStreams: number
  maxBitrateMbps: number | null
  maxEstimatedTrafficBytes: number
  highBandwidthThresholdBytes: number
  estimatedTrafficBytes: number
}

export const SpeedtestProgressMessageSchema = z.object({
  type: z.literal('speedtest_progress'),
  bootId: z.string().min(1).max(128),
  sessionId: z.string().min(8).max(128),
  testId: z.string().min(8).max(128),
  observedAt: z.number().int().nonnegative(),
  phase: z.enum(SPEEDTEST_AGENT_PHASES),
  progress: z.number().finite().min(0).max(1),
  currentMbps: NonNegativeFinite.nullable(),
  latencyMs: NonNegativeFinite.nullable(),
  jitterMs: NonNegativeFinite.nullable(),
  downloadMbps: NonNegativeFinite.nullable(),
  uploadMbps: NonNegativeFinite.nullable(),
  bytes: z.number().int().nonnegative(),
  elapsedMs: z.number().int().nonnegative(),
  error: z.string().max(500).nullable(),
  errorCode: z.enum(SPEEDTEST_ERROR_CODES).nullish(),
  serverId: z.string().max(128).nullish(),
  serverName: z.string().max(160).nullish(),
  serverHost: z.string().max(253).nullish(),
  resolvedIp: z.string().max(64).nullish(),
  transport: z.enum(SPEEDTEST_TRANSPORTS).nullish(),
  currentPort: z.number().int().min(1).max(65535).nullish(),
  downloadPort: z.number().int().min(1).max(65535).nullish(),
  uploadPort: z.number().int().min(1).max(65535).nullish(),
  effectiveStreams: z.number().int().min(1).max(256).nullish(),
  actualDownloadDurationMs: z.number().int().nonnegative().nullish(),
  actualUploadDurationMs: z.number().int().nonnegative().nullish(),
  attempt: z.number().int().nonnegative().nullish(),
  maxAttempts: z.number().int().nonnegative().nullish(),
  endpoint: z.string().max(320).nullish(),
  selectionMs: z.number().int().nonnegative().nullish(),
  attempts: z
    .array(
      z.object({
        serverId: z.string().max(128),
        serverName: z.string().max(160),
        host: z.string().max(253),
        port: z.number().int().min(1).max(65535),
        phase: z.enum(['selecting', 'latency', 'download', 'upload']),
        reason: z.string().max(320),
        code: z.enum(SPEEDTEST_ERROR_CODES).nullable(),
        at: z.number().int().nonnegative(),
        connected: z.boolean(),
      }),
    )
    .max(100)
    .optional(),
  serverFallbacks: z
    .array(
      z.object({
        fromServerId: z.string().max(128),
        fromServerName: z.string().max(160),
        toServerId: z.string().max(128),
        toServerName: z.string().max(160),
        reason: z.string().max(320),
        at: z.number().int().nonnegative(),
      }),
    )
    .max(50)
    .optional(),
})
export type SpeedtestProgressMessage = z.infer<typeof SpeedtestProgressMessageSchema>

export const SpeedtestPointSchema = z.object({
  t: z.number().int().nonnegative(),
  mbps: NonNegativeFinite,
  phase: z.enum(SPEEDTEST_PHASES),
})
export type SpeedtestPoint = z.infer<typeof SpeedtestPointSchema>

export interface SpeedtestLimits {
  downloadDurationMs: number
  uploadDurationMs: number
  maxDownloadBytes: number
  maxUploadBytes: number
  totalTimeoutMs: number
  latencyProbes: number
  defaultDurationSeconds: number
  maxStreams: number
  maxEstimatedTrafficBytes: number
  highBandwidthThresholdBytes: number
  selectionDeadlineMs: number
}

/** Effective configuration preview shown in the launch dialog before starting. */
export interface SpeedtestPreviewDTO {
  machineId: string
  provider: SpeedtestProviderType | 'custom'
  settings: SpeedtestSettingsDTO
  transport: SpeedtestTransport
  candidates: SpeedtestServerCandidate[]
  selectedServerId: string | null
  estimatedTrafficBytes: number
  estimatedMbps: number
  highBandwidth: boolean
  requiresConfirmation: boolean
  maxEstimatedTrafficBytes: number
  canStart: boolean
  reason: string | null
}

export interface SpeedtestDTO {
  id: string
  machineId: string
  status: SpeedtestStatus
  phase: SpeedtestPhase
  progress: number
  target: string
  targetKind: SpeedtestTargetKind
  /** Provider type for new rows; legacy rows keep their server id. */
  provider: string
  serverId: string | null
  serverName: string | null
  targetHost: string
  targetPort: number
  resolvedIp: string | null
  downloadPort: number | null
  uploadPort: number | null
  transport: SpeedtestTransport
  durationSeconds: number
  downloadDurationSeconds: number | null
  uploadDurationSeconds: number | null
  requestedStreams: number | null
  effectiveStreams: number | null
  actualDownloadDurationMs: number | null
  actualUploadDurationMs: number | null
  portStrategy: SpeedtestPortStrategy | null
  mode: SpeedtestMode
  requestedBy: string | null
  createdAt: number
  startedAt: number | null
  finishedAt: number | null
  expiresAt: number
  latencyMs: number | null
  jitterMs: number | null
  downloadMbps: number | null
  uploadMbps: number | null
  bytesTransferred: number
  estimatedTrafficBytes: number | null
  selectionMs: number | null
  attempts: SpeedtestAttempt[]
  serverFallbacks: SpeedtestServerFallbackEvent[]
  errorCode: SpeedtestErrorCode | null
  error: string | null
  points: SpeedtestPoint[]
  limits: SpeedtestLimits
  configSnapshot: SpeedtestConfigSnapshot | null
  live: boolean
}

export function isSpeedtestActiveStatus(status: string): boolean {
  return status === 'queued' || status === 'running' || status === 'cancel_requested'
}

export function isSpeedtestTerminalPhase(phase: string): boolean {
  return (
    phase === 'complete' || phase === 'failed' || phase === 'cancelled' || phase === 'timed_out'
  )
}
