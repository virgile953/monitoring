import { afterEach, describe, expect, test } from 'bun:test'
import { createTestContext, enrollMachine, snapshot, type TestContext } from './helpers.ts'

describe('persisted card sparklines', () => {
  let context: TestContext
  afterEach(() => context?.close())

  test('returns recent database samples in chronological order and attaches them to summaries', () => {
    context = createTestContext()
    const enrolled = enrollMachine(context)
    const now = Date.now()
    const base = {
      machineId: enrolled.machineId,
      bootId: 'boot-1',
      sessionId: 'session-1',
      receivedAt: now,
      currentSessionId: null,
    }
    for (const [sequence, offset, usage] of [
      [1, -10_000, 10],
      [2, -5_000, 40],
      [3, 0, 20],
    ] as const) {
      context.services.telemetry.ingest(
        base,
        sequence,
        now + offset,
        snapshot({ cpu: { ...snapshot().cpu, usagePct: usage } }),
      )
    }

    const sparkline = context.services.analytics
      .recentSparklines([enrolled.machineId])
      .get(enrolled.machineId)
    expect(sparkline).toHaveLength(3)
    expect(sparkline?.map((point) => point.cpu)).toEqual([10, 40, 20])
    expect(sparkline?.[0]?.t).toBeLessThan(sparkline?.[2]?.t ?? 0)
    expect(sparkline?.[0]?.memory).toBeCloseTo(25)

    const [summary] = context.services.analytics.withSparklines(
      context.services.machines.listSummaries(),
    )
    expect(summary?.sparkline).toHaveLength(3)
  })
})
