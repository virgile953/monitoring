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

export const SPEEDTEST_TARGET_KINDS = ['monitoring-server', 'custom'] as const
export type SpeedtestTargetKind = (typeof SPEEDTEST_TARGET_KINDS)[number]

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
}

export interface SpeedtestDTO {
  id: string
  machineId: string
  status: SpeedtestStatus
  phase: SpeedtestPhase
  progress: number
  target: string
  targetKind: SpeedtestTargetKind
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
