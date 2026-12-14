import { createHash } from 'node:crypto'
import type { AppDatabase } from '@monitoring/database'
import { agentConfigurationMachines } from '@monitoring/database'
import type { MonitoringValidationIssue } from '@monitoring/protocol'
import { stableJson } from '@monitoring/protocol'
import { eq } from 'drizzle-orm'

export class AgentConfigurationError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 422,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'AgentConfigurationError'
  }
}

export function conflict(code: string, message: string, details?: Record<string, unknown>): never {
  throw new AgentConfigurationError(409, code, message, details)
}

export function validationError(
  code: string,
  message: string,
  issues?: MonitoringValidationIssue[],
): never {
  throw new AgentConfigurationError(400, code, message, issues ? { issues } : undefined)
}

export function previewFingerprint(value: unknown): string {
  return createHash('sha256').update(stableJson(value)).digest('hex')
}

export const DEFAULT_HEARTBEAT_MS = 10_000
const MAX_HEARTBEAT_MS = 60_000

/**
 * Effective availability thresholds account for the configured heartbeat
 * cadence. Without this, a centrally configured heartbeat longer than the
 * machine's unreachable/offline window would make the server declare a healthy
 * agent unreachable or offline between two normal heartbeats.
 */
export function effectiveAvailabilityWindows(
  unreachableAfterSeconds: number,
  offlineAfterSeconds: number,
  heartbeatMs: number,
): {
  unreachableSeconds: number
  offlineSeconds: number
  unreachableMs: number
  offlineMs: number
} {
  const boundedHeartbeat =
    Number.isFinite(heartbeatMs) && heartbeatMs > 0
      ? Math.min(Math.round(heartbeatMs), MAX_HEARTBEAT_MS)
      : DEFAULT_HEARTBEAT_MS
  const configuredUnreachableMs = Math.max(1, unreachableAfterSeconds || 20) * 1000
  const configuredOfflineMs = Math.max(1, offlineAfterSeconds || 60) * 1000
  const unreachableMs = Math.max(configuredUnreachableMs, boundedHeartbeat * 2 + 2_000)
  const offlineMs = Math.max(
    configuredOfflineMs,
    boundedHeartbeat * 3 + 5_000,
    unreachableMs + 1_000,
  )
  return {
    unreachableMs,
    offlineMs,
    unreachableSeconds: Math.ceil(unreachableMs / 1000),
    offlineSeconds: Math.ceil(offlineMs / 1000),
  }
}

export function effectiveHeartbeatMsForMachine(db: AppDatabase, machineId: string): number {
  const row = db
    .select({
      desiredConfig: agentConfigurationMachines.desiredConfig,
      appliedConfig: agentConfigurationMachines.appliedConfig,
    })
    .from(agentConfigurationMachines)
    .where(eq(agentConfigurationMachines.machineId, machineId))
    .get()
  const intervals =
    (row?.appliedConfig as { intervals?: Record<string, number> } | null)?.intervals ??
    (row?.desiredConfig as { intervals?: Record<string, number> } | null)?.intervals
  const heartbeat = intervals?.heartbeat
  return typeof heartbeat === 'number' && heartbeat > 0 ? heartbeat : DEFAULT_HEARTBEAT_MS
}
