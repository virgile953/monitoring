import { z } from 'zod'

export const SPEEDTEST_PHASES = [
  'queued',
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
  'latency',
  'download',
  'upload',
  'complete',
  'failed',
  'cancelled',
  'timed_out',
] as const
export type SpeedtestAgentPhase = (typeof SPEEDTEST_AGENT_PHASES)[number]

const NonNegativeFinite = z.number().finite().nonnegative()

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

/**
 * External iperf3 servers offered by the dashboard. The advertised capacity is
 * what the provider publishes; it is not a measured or guaranteed rate.
 */
export const SPEEDTEST_PROVIDERS: readonly SpeedtestProvider[] = [
  {
    id: 'scaleway-vitry',
    provider: 'Scaleway',
    location: 'Vitry',
    displayName: 'Scaleway – Vitry',
    capacity: '100 Gbps',
    host: 'ping.online.net',
    portMin: 5200,
    portMax: 5209,
    defaultPort: 5200,
  },
  {
    id: 'moji-idf',
    provider: 'Moji',
    location: 'Île-de-France',
    displayName: 'Moji – Île-de-France',
    capacity: '100 Gbps',
    host: 'iperf3.moji.fr',
    portMin: 5200,
    portMax: 5240,
    defaultPort: 5200,
  },
  {
    id: 'milkywan-croissy',
    provider: 'MilkyWan',
    location: 'Croissy',
    displayName: 'MilkyWan – Croissy',
    capacity: '40 Gbps',
    host: 'speedtest.milkywan.fr',
    portMin: 9200,
    portMax: 9240,
    defaultPort: 9200,
  },
  {
    id: 'bouygues-paris',
    provider: 'Bouygues',
    location: 'Paris',
    displayName: 'Bouygues – Paris',
    capacity: '10 Gbps',
    host: 'paris.bbr.iperf.bytel.fr',
    portMin: 9200,
    portMax: 9240,
    defaultPort: 9200,
  },
  {
    id: 'ovhcloud-roubaix',
    provider: 'OVHcloud',
    location: 'Roubaix',
    displayName: 'OVHcloud – Roubaix',
    capacity: 'Unspecified',
    host: 'lil1-rbx.speedtest.network.ovh.net',
    portMin: 5201,
    portMax: 5201,
    defaultPort: 5201,
  },
] as const

export const SPEEDTEST_SELECTABLE_PROVIDER_IDS = [
  'scaleway-vitry',
  'moji-idf',
  'milkywan-croissy',
  'bouygues-paris',
  'ovhcloud-roubaix',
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
export const SPEEDTEST_DURATION_MIN_SECONDS = 3
export const SPEEDTEST_DURATION_MAX_SECONDS = 30
export const SPEEDTEST_DURATION_DEFAULT_SECONDS = 10

export function speedtestProvider(id: string): SpeedtestProvider | undefined {
  return SPEEDTEST_PROVIDERS.find((provider) => provider.id === id)
}

export function speedtestProviderLabel(id: string): string {
  if (id === 'custom') return 'Custom server'
  if (id === 'monitoring-server') return 'Monitoring server'
  return speedtestProvider(id)?.displayName ?? id
}

export function speedtestTargetLabel(provider: string, host: string, port: number): string {
  return `${speedtestProviderLabel(provider)} · ${host}:${port}`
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
}

export interface SpeedtestDTO {
  id: string
  machineId: string
  status: SpeedtestStatus
  phase: SpeedtestPhase
  progress: number
  target: string
  targetKind: SpeedtestTargetKind
  provider: SpeedtestProviderId
  targetHost: string
  targetPort: number
  durationSeconds: number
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
  error: string | null
  points: SpeedtestPoint[]
  limits: SpeedtestLimits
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
