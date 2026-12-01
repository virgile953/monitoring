import { afterEach, describe, expect, test } from 'bun:test'
import type { TelemetryBatchMessage } from '@monitoring/protocol'
import { eq } from 'drizzle-orm'
import {
  aggregationState,
  filesystemSamples,
  telemetrySnapshots,
} from '../packages/database/src/index.ts'
import { createTestContext, enrollMachine, snapshot, type TestContext } from './helpers.ts'

describe('telemetry batches and raw retention', () => {
  let context: TestContext
  afterEach(() => context?.close())

  test('ingests a batch once and deletes only raw rows older than the cutoff', async () => {
    context = createTestContext()
    const enrolled = enrollMachine(context)
    const bootId = 'batch-boot'
    const sessionId = 'batch-session'
    const now = Date.now()
    const ctx = {
      machineId: enrolled.machineId,
      bootId,
      sessionId,
      receivedAt: now,
      currentSessionId: sessionId,
    }
    const items = [1, 2, 3].map((seq) => ({
      seq,
      observedAt: now - (4 - seq) * 5_000,
      snapshot: snapshot({ cpu: { ...snapshot().cpu, usagePct: seq * 10 } }),
    }))
    const batch: TelemetryBatchMessage = {
      type: 'telemetry_batch',
      bootId,
      sessionId,
      items,
    }

    const results = context.services.telemetry.ingestBatch(ctx, batch)
    expect(results).toHaveLength(3)
    expect(results.every((entry) => entry.accepted && !entry.duplicate)).toBe(true)

    const duplicate = context.services.telemetry.ingestBatch(ctx, {
      ...batch,
      items: [items[1] as (typeof items)[number]],
    })
    expect(duplicate[0]?.duplicate).toBe(true)

    const recent = context.runtime.db
      .select()
      .from(telemetrySnapshots)
      .where(eq(telemetrySnapshots.machineId, enrolled.machineId))
      .all()
    expect(recent).toHaveLength(3)

    const oldObservedAt = now - 25 * 60 * 60_000
    context.services.telemetry.ingest(
      { ...ctx, receivedAt: now },
      50,
      oldObservedAt,
      snapshot({ cpu: { ...snapshot().cpu, usagePct: 99 } }),
    )
    context.runtime.db
      .insert(aggregationState)
      .values({ key: 'rollup:1m', lastBucketStart: now, updatedAt: now })
      .onConflictDoUpdate({
        target: aggregationState.key,
        set: { lastBucketStart: now, updatedAt: now },
      })
      .run()

    const report = await context.services.retention.run(now)
    expect(report.rawDeleted).toBeGreaterThanOrEqual(1)

    const remainingSnapshots = context.runtime.db
      .select()
      .from(telemetrySnapshots)
      .where(eq(telemetrySnapshots.machineId, enrolled.machineId))
      .all()
    expect(remainingSnapshots).toHaveLength(3)
    expect(remainingSnapshots.some((row) => row.sequence === 50)).toBe(false)

    const oldFilesystems = context.runtime.db
      .select()
      .from(filesystemSamples)
      .where(eq(filesystemSamples.machineId, enrolled.machineId))
      .all()
    expect(oldFilesystems.length).toBeGreaterThan(0)
    expect(oldFilesystems.every((row) => row.observedAt >= oldObservedAt + 1)).toBe(true)
  })
})
