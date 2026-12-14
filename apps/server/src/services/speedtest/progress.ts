import type {
  SpeedtestAttempt,
  SpeedtestErrorCode,
  SpeedtestPhase,
  SpeedtestProgressMessage,
  SpeedtestServerFallbackEvent,
  SpeedtestStatus,
  SpeedtestTransport,
} from '@monitoring/protocol'
import {
  classifySpeedtestErrorText,
  type LiveState,
  terminalStatus,
} from '../../modules/speedtests/state.ts'

export interface SpeedtestFinalizeInput {
  status: SpeedtestStatus
  phase: SpeedtestPhase
  latencyMs?: number | null
  jitterMs?: number | null
  downloadMbps?: number | null
  uploadMbps?: number | null
  bytes?: number | null
  error?: string | null
  errorCode?: SpeedtestErrorCode | null
  serverId?: string | null
  serverName?: string | null
  serverHost?: string | null
  resolvedIp?: string | null
  transport?: SpeedtestTransport | null
  downloadPort?: number | null
  uploadPort?: number | null
  effectiveStreams?: number | null
  actualDownloadDurationMs?: number | null
  actualUploadDurationMs?: number | null
  selectionMs?: number | null
  attempts?: SpeedtestAttempt[]
  fallbacks?: SpeedtestServerFallbackEvent[]
}

/** Builds the terminal finalize payload for a progress message. */
export function terminalFinalizeInput(
  message: SpeedtestProgressMessage,
  errorCode: SpeedtestErrorCode | null,
  attempts: SpeedtestAttempt[],
  fallbacks: SpeedtestServerFallbackEvent[],
): SpeedtestFinalizeInput {
  return {
    status: terminalStatus(message.phase),
    phase: message.phase,
    latencyMs: message.latencyMs,
    jitterMs: message.jitterMs,
    downloadMbps: message.downloadMbps,
    uploadMbps: message.uploadMbps,
    bytes: message.bytes,
    error: message.error,
    errorCode:
      message.phase === 'complete'
        ? null
        : (errorCode ??
          (message.phase === 'cancelled'
            ? 'CANCELLED'
            : message.phase === 'timed_out'
              ? 'TEST_TIMEOUT'
              : classifySpeedtestErrorText(message.error))),
    serverId: message.serverId ?? null,
    serverName: message.serverName ?? null,
    serverHost: message.serverHost ?? null,
    resolvedIp: message.resolvedIp ?? null,
    transport: message.transport ?? null,
    downloadPort: message.downloadPort ?? null,
    uploadPort: message.uploadPort ?? null,
    effectiveStreams: message.effectiveStreams ?? null,
    actualDownloadDurationMs: message.actualDownloadDurationMs ?? null,
    actualUploadDurationMs: message.actualUploadDurationMs ?? null,
    selectionMs: message.selectionMs ?? null,
    attempts: message.attempts === undefined ? undefined : attempts,
    fallbacks: message.serverFallbacks === undefined ? undefined : fallbacks,
  }
}

/**
 * Applies a non-terminal (or retry-in-progress) progress message to the live
 * state. Returns the same object it mutated so callers can store it.
 */
export function applyProgress(
  state: LiveState,
  message: SpeedtestProgressMessage,
  errorCode: SpeedtestErrorCode | null,
  retryableInProgress: boolean,
  now: number,
  maxPoints: number,
): LiveState {
  state.phase = retryableInProgress ? 'selecting' : message.phase
  state.progress = retryableInProgress ? Math.min(message.progress, 0.99) : message.progress
  state.currentMbps = message.currentMbps
  state.latencyMs = message.latencyMs ?? state.latencyMs
  state.jitterMs = message.jitterMs ?? state.jitterMs
  state.downloadMbps = message.downloadMbps ?? state.downloadMbps
  state.uploadMbps = message.uploadMbps ?? state.uploadMbps
  state.bytes = Math.max(state.bytes, message.bytes)
  state.elapsedMs = message.elapsedMs
  state.updatedAt = now
  state.serverId = message.serverId ?? state.serverId
  state.serverName = message.serverName ?? state.serverName
  state.serverHost = message.serverHost ?? state.serverHost
  state.resolvedIp = message.resolvedIp ?? state.resolvedIp
  state.transport = message.transport ?? state.transport
  state.currentPort = message.currentPort ?? state.currentPort
  state.downloadPort = message.downloadPort ?? state.downloadPort
  state.uploadPort = message.uploadPort ?? state.uploadPort
  state.effectiveStreams = message.effectiveStreams ?? state.effectiveStreams
  state.actualDownloadDurationMs =
    message.actualDownloadDurationMs ?? state.actualDownloadDurationMs
  state.actualUploadDurationMs = message.actualUploadDurationMs ?? state.actualUploadDurationMs
  state.attempt = message.attempt ?? state.attempt
  state.maxAttempts = message.maxAttempts ?? state.maxAttempts
  state.endpoint = message.endpoint ?? state.endpoint
  state.selectionMs = message.selectionMs ?? state.selectionMs
  state.errorCode = errorCode ?? state.errorCode
  if (message.attempts !== undefined) state.attempts = message.attempts
  if (message.serverFallbacks !== undefined) state.serverFallbacks = message.serverFallbacks
  if (message.currentMbps !== null && message.currentMbps > 0) {
    state.points.push({
      t: message.observedAt,
      mbps: message.currentMbps,
      phase: state.phase,
    })
    if (state.points.length > maxPoints) state.points.splice(0, state.points.length - maxPoints)
  }
  return state
}
