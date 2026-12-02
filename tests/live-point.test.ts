import { describe, expect, test } from 'bun:test'
import { livePointFromTelemetry } from '../apps/web/src/lib/live-point.ts'
import type { DashboardTelemetry } from '../packages/protocol/src/index.ts'
import { snapshot } from './helpers.ts'

describe('live dashboard telemetry', () => {
  test('uses observation time and the server accounting rates', () => {
    const message: DashboardTelemetry = {
      type: 'telemetry',
      machineId: 'machine-1',
      observedAt: 1_700_000_000_000,
      receivedAt: 1_700_000_000_900,
      netRxBps: 120,
      netTxBps: 80,
      snapshot: snapshot({
        cpu: { ...snapshot().cpu, usagePct: 42.5 },
        memory: {
          ...snapshot().memory,
          totalBytes: 1000,
          usedBytes: 250,
        },
      }),
    }
    expect(livePointFromTelemetry(message)).toEqual({
      t: 1_700_000_000_000,
      cpu: 42.5,
      memory: 25,
      netRx: 120,
      netTx: 80,
    })
  })
})
