import type { latencyCurrent } from '@monitoring/database'
import type { LatencyCellDTO } from '@monitoring/protocol'

export function latencyCell(
  row: typeof latencyCurrent.$inferSelect & {
    stale?: boolean
    configured?: boolean
  },
  staleAfterMs: number,
  now = Date.now(),
): LatencyCellDTO {
  return {
    sourceMachineId: row.sourceMachineId,
    targetMachineId: row.targetMachineId,
    transport: row.transport,
    method: row.method,
    address: row.address,
    observedAt: row.observedAt,
    receivedAt: row.receivedAt,
    minRttMs: row.minRttMs,
    avgRttMs: row.avgRttMs,
    maxRttMs: row.maxRttMs,
    jitterMs: row.jitterMs,
    packetLossPct: row.packetLossPct,
    probeCount: row.probeCount,
    successCount: row.successCount,
    reachable: row.reachable,
    directConnection: row.directConnection,
    relayed: row.relayed,
    error: row.error,
    lastSuccessAt: row.lastSuccessAt,
    stale: row.stale ?? now - (row.lastAttemptAt ?? 0) > staleAfterMs,
    unsupported: Boolean(row.error?.toLowerCase().startsWith('unsupported')),
    configured: row.configured ?? true,
  }
}

export function emptyLatencyCell(
  sourceMachineId: string,
  targetMachineId: string,
  configured: boolean,
): LatencyCellDTO {
  return {
    sourceMachineId,
    targetMachineId,
    transport: null,
    method: null,
    address: null,
    observedAt: null,
    receivedAt: null,
    minRttMs: null,
    avgRttMs: null,
    maxRttMs: null,
    jitterMs: null,
    packetLossPct: null,
    probeCount: 0,
    successCount: 0,
    reachable: null,
    directConnection: null,
    relayed: null,
    error: null,
    lastSuccessAt: null,
    stale: false,
    unsupported: false,
    configured,
  }
}
