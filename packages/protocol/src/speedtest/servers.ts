// External server registry
// ---------------------------------------------------------------------------

import {
  SPEEDTEST_MAX_EXPANDED_PORTS_DEFAULT,
  parsePortExpression,
} from './ports.ts'
import type {
  SpeedtestDirection,
  SpeedtestProviderType,
  SpeedtestServerClassification,
  SpeedtestServerIpVersion,
  SpeedtestTransport,
} from './vocabulary.ts'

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
