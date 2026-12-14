import { timingSafeEqual } from 'node:crypto'
import type {
  SpeedtestAttempt,
  SpeedtestErrorCode,
  SpeedtestPhase,
  SpeedtestPoint,
  SpeedtestServerFallbackEvent,
  SpeedtestStatus,
  SpeedtestTransport,
} from '@monitoring/protocol'
import { isSpeedtestErrorCode } from '@monitoring/protocol'

export const MAX_POINTS = 600
export const MAX_ATTEMPTS = 100
export const MAX_FALLBACKS = 50

export interface LiveState {
  phase: SpeedtestPhase
  progress: number
  currentMbps: number | null
  latencyMs: number | null
  jitterMs: number | null
  downloadMbps: number | null
  uploadMbps: number | null
  bytes: number
  elapsedMs: number
  points: SpeedtestPoint[]
  updatedAt: number
  serverId: string | null
  serverName: string | null
  serverHost: string | null
  resolvedIp: string | null
  transport: SpeedtestTransport | null
  currentPort: number | null
  downloadPort: number | null
  uploadPort: number | null
  effectiveStreams: number | null
  actualDownloadDurationMs: number | null
  actualUploadDurationMs: number | null
  attempt: number | null
  maxAttempts: number | null
  endpoint: string | null
  selectionMs: number | null
  errorCode: SpeedtestErrorCode | null
  attempts: SpeedtestAttempt[]
  serverFallbacks: SpeedtestServerFallbackEvent[]
}

export function emptyLiveState(now: number): LiveState {
  return {
    phase: 'queued',
    progress: 0,
    currentMbps: null,
    latencyMs: null,
    jitterMs: null,
    downloadMbps: null,
    uploadMbps: null,
    bytes: 0,
    elapsedMs: 0,
    points: [],
    updatedAt: now,
    serverId: null,
    serverName: null,
    serverHost: null,
    resolvedIp: null,
    transport: null,
    currentPort: null,
    downloadPort: null,
    uploadPort: null,
    effectiveStreams: null,
    actualDownloadDurationMs: null,
    actualUploadDurationMs: null,
    attempt: null,
    maxAttempts: null,
    endpoint: null,
    selectionMs: null,
    errorCode: null,
    attempts: [],
    serverFallbacks: [],
  }
}

export function sanitizeAttempts(value: unknown): SpeedtestAttempt[] {
  if (!Array.isArray(value)) return []
  return value
    .filter(
      (entry): entry is SpeedtestAttempt =>
        typeof entry === 'object' &&
        entry !== null &&
        typeof (entry as SpeedtestAttempt).serverId === 'string' &&
        typeof (entry as SpeedtestAttempt).host === 'string' &&
        Number.isInteger((entry as SpeedtestAttempt).port),
    )
    .slice(0, MAX_ATTEMPTS)
    .map((entry) => ({
      serverId: entry.serverId.slice(0, 128),
      serverName: String(entry.serverName ?? '').slice(0, 160),
      host: entry.host.slice(0, 253),
      port: entry.port,
      phase: normalizeAttemptPhase(entry.phase),
      reason: String(entry.reason ?? '').slice(0, 320),
      code: isSpeedtestErrorCode(entry.code) ? entry.code : null,
      at: Number.isFinite(entry.at) ? Math.trunc(entry.at) : Date.now(),
      connected: entry.connected === true,
    }))
}

export function sanitizeFallbacks(value: unknown): SpeedtestServerFallbackEvent[] {
  if (!Array.isArray(value)) return []
  return value
    .filter(
      (entry): entry is SpeedtestServerFallbackEvent =>
        typeof entry === 'object' &&
        entry !== null &&
        typeof (entry as SpeedtestServerFallbackEvent).fromServerId === 'string' &&
        typeof (entry as SpeedtestServerFallbackEvent).toServerId === 'string',
    )
    .slice(0, MAX_FALLBACKS)
    .map((entry) => ({
      fromServerId: entry.fromServerId.slice(0, 128),
      fromServerName: String(entry.fromServerName ?? '').slice(0, 160),
      toServerId: entry.toServerId.slice(0, 128),
      toServerName: String(entry.toServerName ?? '').slice(0, 160),
      reason: String(entry.reason ?? '').slice(0, 320),
      at: Number.isFinite(entry.at) ? Math.trunc(entry.at) : Date.now(),
    }))
}

export function normalizeAttemptPhase(value: unknown): SpeedtestAttempt['phase'] {
  if (value === 'latency' || value === 'download' || value === 'upload' || value === 'selecting') {
    return value
  }
  return 'selecting'
}

export function terminalStatus(phase: string): SpeedtestStatus {
  if (phase === 'complete') return 'completed'
  if (phase === 'cancelled') return 'cancelled'
  if (phase === 'timed_out') return 'timed_out'
  return 'failed'
}

export function classifySpeedtestErrorText(value: string | null | undefined): SpeedtestErrorCode {
  const text = (value ?? '').toLowerCase()
  if (!text) return 'UNKNOWN_ERROR'
  if (text.includes('server is busy') || text.includes('busy running a test')) return 'SERVER_BUSY'
  if (text.includes('connection refused')) return 'CONNECTION_REFUSED'
  if (text.includes('no route to host') || text.includes('unreachable')) return 'HOST_UNREACHABLE'
  if (
    text.includes('name or service not known') ||
    text.includes('no such host') ||
    text.includes('name resolution')
  ) {
    return 'DNS_FAILURE'
  }
  if (text.includes('authentication') || text.includes('password')) {
    return 'AUTHENTICATION_REQUIRED'
  }
  if (text.includes('unknown parameter') || text.includes('unrecognized option')) {
    return 'SERVER_REJECTED_PARAMETERS'
  }
  if (text.includes('protocol') && text.includes('mismatch')) return 'PROTOCOL_MISMATCH'
  if (text.includes('not installed') || text.includes('not found in path')) {
    return 'IPERF3_NOT_INSTALLED'
  }
  if (text.includes('traffic limit')) return 'TRAFFIC_LIMIT_REACHED'
  if (text.includes('timed out') || text.includes('timeout') || text.includes('deadline')) {
    return 'TEST_TIMEOUT'
  }
  return 'UNKNOWN_ERROR'
}

export function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

export function portOrNull(value: unknown): number | null {
  const parsed = numberOrNull(value)
  return parsed !== null && Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535
    ? parsed
    : null
}

export function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value ? value.slice(0, 253) : null
}

export function tokensMatch(expected: string, provided: string): boolean {
  const left = Buffer.from(expected)
  const right = Buffer.from(provided)
  return left.length === right.length && timingSafeEqual(left, right)
}
