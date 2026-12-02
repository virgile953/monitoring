import type { DashboardTelemetry } from '@monitoring/protocol'

export interface LivePoint {
  t: number
  cpu: number
  memory: number
  netRx: number
  netTx: number
}

export function livePointFromTelemetry(message: DashboardTelemetry): LivePoint {
  return {
    t: message.observedAt,
    cpu: message.snapshot.cpu.usagePct,
    memory:
      message.snapshot.memory.totalBytes > 0
        ? (message.snapshot.memory.usedBytes / message.snapshot.memory.totalBytes) * 100
        : 0,
    netRx: message.netRxBps,
    netTx: message.netTxBps,
  }
}
