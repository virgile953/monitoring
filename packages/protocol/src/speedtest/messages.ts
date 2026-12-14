// ---------------------------------------------------------------------------
// Attempts, snapshots and progress messages
// ---------------------------------------------------------------------------

import { z } from 'zod'
import type { SpeedtestServerCandidate } from './servers.ts'
import type { SpeedtestRetrySettings, SpeedtestSettingsDTO } from './settings.ts'
import type {
  SpeedtestDirectionMode,
  SpeedtestErrorCode,
  SpeedtestIpVersion,
  SpeedtestMode,
  SpeedtestPhase,
  SpeedtestPortStrategy,
  SpeedtestProviderType,
  SpeedtestSelectionStrategy,
  SpeedtestStatus,
  SpeedtestTargetKind,
  SpeedtestTransport,
} from './vocabulary.ts'
import {
  SPEEDTEST_AGENT_PHASES,
  SPEEDTEST_ERROR_CODES,
  SPEEDTEST_PHASES,
  SPEEDTEST_TRANSPORTS,
} from './vocabulary.ts'

const NonNegativeFinite = z.number().finite().nonnegative()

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
