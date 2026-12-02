import { afterEach, describe, expect, test } from 'bun:test'
import { telemetryRollups } from '../packages/database/src/index.ts'
import { createTestContext, enrollMachine, snapshot, type TestContext } from './helpers.ts'

describe('history gap rendering', () => {
  let context: TestContext
  afterEach(() => context?.close())

  test('fills long missing raw 5s runs with null points on a shared timeline', () => {
    context = createTestContext()
    const enrolled = enrollMachine(context)
    const now = Date.now()
    const base = Math.floor(now / 5_000) * 5_000 - 120_000
    const ctx = {
      machineId: enrolled.machineId,
      bootId: 'boot-history',
      sessionId: 'session-history',
      receivedAt: now,
      currentSessionId: null,
    }
    for (let index = 0; index < 3; index += 1) {
      context.services.telemetry.ingest(
        ctx,
        index + 1,
        base + index * 60_000,
        snapshot({ cpu: { ...snapshot().cpu, usagePct: 10 + index * 10 } }),
      )
    }

    const history = context.services.analytics.history(
      enrolled.machineId,
      base,
      base + 120_000,
      '5s',
    )
    expect(history.cpu).toHaveLength(25)
    expect(history.cpu[0]?.last).toBe(10)
    expect(history.cpu[1]?.last).toBeNull()
    expect(history.cpu[12]?.last).toBe(20)
    expect(history.cpu[24]?.last).toBe(30)
    expect(history.memory[1]?.t).toBe(history.cpu[1]?.t)
    expect(history.memory[1]?.last).toBeNull()
  })

  test('fills long missing rollup buckets with null points', () => {
    context = createTestContext()
    const enrolled = enrollMachine(context)
    const base = Math.floor(Date.now() / 900_000) * 900_000 - 3_600_000
    for (const [offset, cpu] of [
      [0, 10],
      [3_600_000, 30],
    ] as const) {
      context.runtime.db
        .insert(telemetryRollups)
        .values({
          machineId: enrolled.machineId,
          resolution: '15m',
          bucketStart: base + offset,
          sampleCount: 1,
          coverageMs: 5_000,
          cpuAvg: cpu,
        })
        .run()
    }

    const history = context.services.analytics.history(
      enrolled.machineId,
      base,
      base + 3_600_000,
      '15m',
    )
    expect(history.cpu).toHaveLength(5)
    expect(history.cpu[0]?.avg).toBe(10)
    expect(history.cpu[1]?.avg).toBeNull()
    expect(history.cpu[3]?.avg).toBeNull()
    expect(history.cpu[4]?.avg).toBe(30)
    expect(history.netRx[1]?.t).toBe(history.cpu[1]?.t)
  })
})
