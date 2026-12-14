import type {
  SpeedtestLaunchOverrides,
  SpeedtestServerCandidate,
  SpeedtestServerDTO,
  SpeedtestServerIpVersion,
  SpeedtestSettingsDTO,
} from '@monitoring/protocol'
import { parsePortExpression } from '@monitoring/protocol'
import { SpeedtestError } from '../speedtest-errors.ts'
import { validCidrList } from '../speedtest-validation.ts'
import {
  DIRECTION_MODES,
  IP_VERSIONS,
  PORT_STRATEGIES,
  PROVIDERS,
  SELECTION_STRATEGIES,
  TRANSPORTS,
} from './vocabulary.ts'

export interface RankedServer {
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

export function mergeSettings(
  global: SpeedtestSettingsDTO,
  machine: Partial<SpeedtestSettingsDTO>,
  launch: SpeedtestLaunchOverrides,
  provider: 'external-iperf3' | 'internal-http' | 'custom',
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

export function validateSettings(settings: SpeedtestSettingsDTO): void {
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

export function serverCandidate(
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

export function ineligibleReason(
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

export function automaticScore(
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

export const SPEEDTEST_DEFAULT_CUSTOM_PORT = 5200

export function pickLaunchSettings(
  launch: SpeedtestLaunchOverrides,
): Partial<SpeedtestSettingsDTO> {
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

export function regionMatches(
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

export function isIpAddress(host: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':')
}
