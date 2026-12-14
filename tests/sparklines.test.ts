import { afterEach, describe, expect, test } from 'bun:test'
import { mergeSparklinePoints, SPARKLINE_WINDOW_MS } from '../apps/web/src/lib/sparkline.ts'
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

  test('keeps the full recent time window at a high collection frequency', () => {
    context = createTestContext()
    const enrolled = enrollMachine(context)
    const now = Date.now()
    const base = {
      machineId: enrolled.machineId,
      bootId: 'boot-high-frequency',
      sessionId: 'session-high-frequency',
      receivedAt: now,
      currentSessionId: null,
    }
    for (let index = 0; index < 150; index += 1) {
      const observedAt = now - (149 - index) * 2_000
      context.services.telemetry.ingest(
        base,
        index + 1,
        observedAt,
        snapshot({ cpu: { ...snapshot().cpu, usagePct: (index % 100) + 1 } }),
      )
    }
    context.services.telemetry.ingest(
      base,
      151,
      now - SPARKLINE_WINDOW_MS - 10_000,
      snapshot({ cpu: { ...snapshot().cpu, usagePct: 99 } }),
    )

    const sparkline = context.services.analytics
      .recentSparklines([enrolled.machineId])
      .get(enrolled.machineId)
    expect(sparkline).toHaveLength(150)
    expect(sparkline?.[0]?.t).toBe(now - 149 * 2_000)
    expect(sparkline?.[149]?.t).toBe(now)
    expect(sparkline?.[0]?.cpu).toBe(1)

    const merged = mergeSparklinePoints(
      sparkline?.map((point) => ({ ...point, cpu: point.cpu ?? 0 })) ?? [],
      [
        { t: now + 2_000, cpu: 42, memory: 20, netRx: 1, netTx: 2 },
        { t: now - SPARKLINE_WINDOW_MS - 2_000, cpu: 7, memory: 10, netRx: 1, netTx: 2 },
      ],
    )
    expect(merged).toHaveLength(151)
    expect(merged[merged.length - 1]?.t).toBe(now + 2_000)
    expect(merged[merged.length - 1]?.cpu).toBe(42)
    expect(merged[0]?.t).toBe(now - 298_000)
  })
})
