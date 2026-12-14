import type { AppDatabase } from '@monitoring/database'
import { latencyMeasurements, latencyRollups } from '@monitoring/database'
import type { LatencyHistoryDTO, LatencyHistoryPoint } from '@monitoring/protocol'
import { and, eq, gte, lte } from 'drizzle-orm'
import { latencyResolution } from './policy.ts'

export interface LatencyHistoryInput {
  sourceMachineId: string
  targetMachineId: string
  transport?: string
  method?: string
  from: number
  to: number
  resolution?: string
}

export function readLatencyHistory(db: AppDatabase, input: LatencyHistoryInput): LatencyHistoryDTO {
  const resolution = latencyResolution(input.resolution, input.to - input.from)
  let points: LatencyHistoryPoint[]
  if (resolution === 'raw') {
    points = db
      .select()
      .from(latencyMeasurements)
      .where(
        and(
          eq(latencyMeasurements.sourceMachineId, input.sourceMachineId),
          eq(latencyMeasurements.targetMachineId, input.targetMachineId),
          input.transport ? eq(latencyMeasurements.transport, input.transport) : undefined,
          input.method ? eq(latencyMeasurements.method, input.method) : undefined,
          gte(latencyMeasurements.observedAt, input.from),
          lte(latencyMeasurements.observedAt, input.to),
        ),
      )
      .orderBy(latencyMeasurements.observedAt)
      .limit(3000)
      .all()
      .map((row) => ({
        t: row.observedAt,
        min: row.minRttMs,
        avg: row.avgRttMs,
        max: row.maxRttMs,
        jitter: row.jitterMs,
        loss: row.packetLossPct,
        probes: row.probeCount,
        success: row.successCount,
        reachable: row.reachable,
      }))
  } else {
    points = db
      .select()
      .from(latencyRollups)
      .where(
        and(
          eq(latencyRollups.sourceMachineId, input.sourceMachineId),
          eq(latencyRollups.targetMachineId, input.targetMachineId),
          input.transport ? eq(latencyRollups.transport, input.transport) : undefined,
          input.method ? eq(latencyRollups.method, input.method) : undefined,
          eq(latencyRollups.resolution, resolution),
          gte(latencyRollups.bucket, input.from),
          lte(latencyRollups.bucket, input.to),
        ),
      )
      .orderBy(latencyRollups.bucket)
      .limit(3000)
      .all()
      .map((row) => ({
        t: row.bucket,
        min: row.minRttMs,
        avg: row.avgRttMs,
        max: row.maxRttMs,
        jitter: row.jitterMs,
        loss: row.packetLossPct,
        probes: row.probeCount,
        success: row.successCount,
        reachable: row.reachableCount > 0,
      }))
  }
  return {
    sourceMachineId: input.sourceMachineId,
    targetMachineId: input.targetMachineId,
    transport: input.transport ?? 'all',
    method: input.method ?? 'all',
    from: input.from,
    to: input.to,
    resolution,
    points,
  }
}
