import type {
  SpeedtestConfigSnapshot,
  SpeedtestDirectionMode,
  SpeedtestIpVersion,
  SpeedtestLaunchOverrides,
  SpeedtestSelectionStrategy,
  SpeedtestServerCandidate,
  SpeedtestSettingsDTO,
  SpeedtestTargetKind,
  SpeedtestTransport,
} from '@monitoring/protocol'
import { parsePortExpression, speedtestTargetLabel } from '@monitoring/protocol'
import type { AppConfig } from '../../config.ts'
import { SpeedtestError } from '../speedtest-errors.ts'
import type { EffectiveSpeedtestConfig, SpeedtestTrafficEstimate } from '../speedtest-settings.ts'

export const MAX_IPERF3_TIMEOUT_MS = 420_000
export const HTTP_ESTIMATED_MULTIPLIER = 1

export type SpeedtestMode = 'iperf3' | 'http'

export interface ResolvedTarget {
  mode: SpeedtestMode
  provider: string
  targetKind: SpeedtestTargetKind
  effective: EffectiveSpeedtestConfig
  settings: SpeedtestSettingsDTO
  candidates: SpeedtestServerCandidate[]
  primary: SpeedtestServerCandidate | null
  host: string
  port: number
  portExpression: string | null
  durationSeconds: number
  timeoutMs: number
  estimate: SpeedtestTrafficEstimate
  snapshot: SpeedtestConfigSnapshot
  /** Present for the legacy self-hosted HTTP transfer mode. */
  base?: string
}

/**
 * Narrows the eligible candidate list to the ports explicitly requested by an
 * operator. Custom targets own their port expression and are left untouched.
 */
export function filterCandidatesForPorts(
  candidates: SpeedtestServerCandidate[],
  portExpression: string | null,
  maxExpandedPorts: number,
): SpeedtestServerCandidate[] {
  if (!portExpression) return candidates
  const requested = parsePortExpression(portExpression, maxExpandedPorts)
  if (!requested.valid) {
    throw new SpeedtestError('invalid_port', requested.error ?? 'Invalid port expression', 422)
  }
  const filtered = candidates
    .map((candidate) => ({
      ...candidate,
      ports: requested.ports.filter((port) => candidate.ports.includes(port)),
    }))
    .filter((candidate) => candidate.ports.length > 0)
  if (!filtered.length) {
    throw new SpeedtestError(
      'invalid_port',
      'The requested ports are not published by any eligible server',
      422,
    )
  }
  return filtered
}

export function assertCandidatesHavePorts(candidates: SpeedtestServerCandidate[]): void {
  for (const candidate of candidates) {
    if (!candidate.ports.length) {
      throw new SpeedtestError(
        'invalid_port',
        `${candidate.name} has no validated ports for this test`,
        422,
      )
    }
  }
}

export function iperf3Timeout(config: AppConfig, settings: SpeedtestSettingsDTO): number {
  const latencyBudget = config.speedtestLatencyProbes * 5_000
  const transferBudget =
    (settings.downloadDurationSeconds +
      settings.uploadDurationSeconds +
      settings.warmupSeconds * 2) *
      1000 +
    25_000
  return Math.min(
    MAX_IPERF3_TIMEOUT_MS,
    Math.max(30_000, settings.selectionDeadlineMs + transferBudget + latencyBudget + 15_000),
  )
}

export function maxTestBytes(
  estimate: SpeedtestTrafficEstimate,
  settings: SpeedtestSettingsDTO,
): number {
  return Math.min(
    settings.maxEstimatedTrafficBytes,
    Math.max(estimate.bytes * 2, estimate.bytes + 256 * 1024 * 1024),
  )
}

/** HTTP estimates are capped by the byte limits of the transfer endpoints. */
export function httpEstimate(config: AppConfig): SpeedtestTrafficEstimate {
  return {
    bytes:
      (config.speedtestMaxDownloadBytes + config.speedtestMaxUploadBytes) *
      HTTP_ESTIMATED_MULTIPLIER,
    mbps: 1000,
    directions: 2,
    secondsPerDirection: 1,
  }
}

export function buildHttpPayload(input: {
  testId: string
  base: string
  token: string
  target: ResolvedTarget
  config: AppConfig
}): Record<string, unknown> {
  const { testId, base, token, target, config } = input
  const at = (kind: string) =>
    `${base}/speedtest/${kind}?test=${encodeURIComponent(testId)}&token=${encodeURIComponent(token)}`
  return {
    testId,
    mode: 'http',
    latencyUrl: at('latency'),
    downloadUrl: at('download'),
    uploadUrl: at('upload'),
    latencyProbes: config.speedtestLatencyProbes,
    downloadDurationMs: config.speedtestDownloadDurationMs,
    uploadDurationMs: config.speedtestUploadDurationMs,
    maxDownloadBytes: config.speedtestMaxDownloadBytes,
    maxUploadBytes: config.speedtestMaxUploadBytes,
    totalTimeoutMs: target.timeoutMs,
    target: target.portExpression ?? target.host,
  }
}

export function buildIperf3Payload(input: {
  testId: string
  target: ResolvedTarget
  fallbackCapable: boolean
  config: AppConfig
  lastSuccessfulPorts: Record<string, number>
}): Record<string, unknown> {
  const { testId, target, fallbackCapable, config, lastSuccessfulPorts } = input
  const settings = target.settings
  if (!fallbackCapable) {
    // Older agents reject unknown payload fields. Give them one validated
    // target and port; automatic fallback remains a backend-side choice.
    return {
      testId,
      mode: 'iperf3',
      targetHost: target.host,
      targetPort: target.port,
      durationSeconds: Math.min(settings.downloadDurationSeconds, 30),
      latencyProbes: config.speedtestLatencyProbes,
      totalTimeoutMs: Math.min(target.timeoutMs, 180_000),
      target: target.primary
        ? speedtestTargetLabel(target.primary.name, target.host, target.port)
        : target.host,
    }
  }
  return {
    testId,
    mode: 'iperf3',
    provider: 'external-iperf3',
    transport: settings.transport,
    candidates: target.candidates.map((candidate) => ({
      serverId: candidate.serverId,
      name: candidate.name,
      host: candidate.host,
      transport: candidate.transport,
      ports: candidate.ports,
      maxDurationSeconds: candidate.maxDurationSeconds,
      maxStreams: candidate.maxStreams,
      maxBitrateMbps: candidate.maxBitrateMbps,
      directions: candidate.directions,
    })),
    lastSuccessfulPorts,
    portStrategy: settings.retry.portStrategy,
    retry: {
      onBusy: settings.retry.onBusy,
      onRefused: settings.retry.onRefused,
      onTimeout: settings.retry.onTimeout,
      maxPortAttempts: settings.retry.maxPortAttempts,
      minDelayMs: settings.retry.minRetryDelayMs,
      maxDelayMs: settings.retry.maxRetryDelayMs,
    },
    serverFallbackEnabled: settings.serverFallbackEnabled,
    maxServersAttempted: settings.maxServersAttempted,
    selectionDeadlineMs: settings.selectionDeadlineMs,
    downloadDurationSeconds: settings.downloadDurationSeconds,
    uploadDurationSeconds: settings.uploadDurationSeconds,
    warmupSeconds: settings.warmupSeconds,
    streams: settings.streams,
    reportingIntervalMs: settings.reportingIntervalMs,
    ipVersion: settings.ipVersion,
    interfaceName: settings.interfaceName,
    connectionTimeoutMs: settings.connectionTimeoutMs,
    direction: settings.direction,
    latencyProbes: config.speedtestLatencyProbes,
    totalTimeoutMs: target.timeoutMs,
    maxTestBytes: maxTestBytes(target.estimate, settings),
    maxAggregateBitrateMbps: settings.maxAggregateBitrateMbps,
    allowPrivateTargets: settings.allowPrivateTargets,
    trustedPrivateCidrs: settings.trustedPrivateCidrs,
    target: target.primary ? `${target.primary.name} · ${target.host}:${target.port}` : target.host,
  }
}

export function snapshotFor(
  effective: EffectiveSpeedtestConfig,
  candidates: SpeedtestServerCandidate[],
  primary: SpeedtestServerCandidate | null,
  estimate: SpeedtestTrafficEstimate | null,
): SpeedtestConfigSnapshot {
  const settings = effective.settings
  return {
    provider: effective.provider === 'custom' ? 'external-iperf3' : effective.provider,
    transport: settings.transport,
    serverSelection: settings.serverSelection,
    preferredRegion: settings.preferredRegion,
    serverId: primary?.serverId ?? null,
    serverName: primary?.name ?? null,
    serverHost: primary?.host ?? null,
    portExpression: effective.portExpression,
    country: primary?.country ?? null,
    region: primary?.region ?? null,
    capacityMbps: primary?.capacityMbps ?? null,
    candidates,
    direction: settings.direction,
    downloadDurationSeconds: settings.downloadDurationSeconds,
    uploadDurationSeconds: settings.uploadDurationSeconds,
    warmupSeconds: settings.warmupSeconds,
    streams: settings.streams,
    reportingIntervalMs: settings.reportingIntervalMs,
    ipVersion: settings.ipVersion,
    interfaceName: settings.interfaceName,
    connectionTimeoutMs: settings.connectionTimeoutMs,
    portStrategy: settings.retry.portStrategy,
    retry: settings.retry,
    serverFallbackEnabled: settings.serverFallbackEnabled,
    maxServersAttempted: settings.maxServersAttempted,
    selectionDeadlineMs: settings.selectionDeadlineMs,
    maxDurationSeconds: settings.maxDurationSeconds,
    maxStreams: settings.maxStreams,
    maxBitrateMbps: settings.maxAggregateBitrateMbps,
    maxEstimatedTrafficBytes: settings.maxEstimatedTrafficBytes,
    highBandwidthThresholdBytes: settings.highBandwidthThresholdBytes,
    estimatedTrafficBytes: estimate?.bytes ?? 0,
  }
}

export interface SpeedtestStartOptions {
  /** HTTP-only legacy selector; iperf3 is the supported execution mode. */
  provider?: string
  host?: string
  port?: number
  portExpression?: string
  durationSeconds?: number
  mode?: string
  transport?: SpeedtestTransport
  serverSelection?: SpeedtestSelectionStrategy
  preferredServerId?: string
  serverId?: string
  direction?: SpeedtestDirectionMode
  downloadDurationSeconds?: number
  uploadDurationSeconds?: number
  warmupSeconds?: number
  streams?: number
  reportingIntervalMs?: number
  ipVersion?: SpeedtestIpVersion
  interfaceName?: string | null
  connectionTimeoutMs?: number
  confirmHighBandwidth?: boolean
}

/** Legacy callers pass launch overrides in the HTTP start body. */
export function launchOverrides(input: {
  provider?: string
  host?: string
  port?: number
  portExpression?: string
  mode?: string
  transport?: SpeedtestSettingsDTO['transport']
  serverSelection?: SpeedtestSettingsDTO['serverSelection']
  preferredServerId?: string
  serverId?: string
  direction?: SpeedtestSettingsDTO['direction']
  downloadDurationSeconds?: number
  uploadDurationSeconds?: number
  durationSeconds?: number
  warmupSeconds?: number
  streams?: number
  reportingIntervalMs?: number
  ipVersion?: SpeedtestSettingsDTO['ipVersion']
  interfaceName?: string | null
  connectionTimeoutMs?: number
  confirmHighBandwidth?: boolean
}): SpeedtestLaunchOverrides {
  return {
    provider: input.provider as SpeedtestLaunchOverrides['provider'],
    host: input.host,
    port: input.port,
    portExpression: input.portExpression,
    mode: input.mode as SpeedtestMode | undefined,
    transport: input.transport,
    serverSelection: input.serverSelection,
    preferredServerId: input.preferredServerId ?? input.serverId,
    direction: input.direction,
    downloadDurationSeconds: input.downloadDurationSeconds ?? input.durationSeconds ?? undefined,
    uploadDurationSeconds: input.uploadDurationSeconds ?? input.durationSeconds ?? undefined,
    warmupSeconds: input.warmupSeconds,
    streams: input.streams,
    reportingIntervalMs: input.reportingIntervalMs,
    ipVersion: input.ipVersion,
    interfaceName: input.interfaceName,
    connectionTimeoutMs: input.connectionTimeoutMs,
    confirmHighBandwidth: input.confirmHighBandwidth,
  }
}
