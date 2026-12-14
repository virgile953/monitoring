#!/usr/bin/env bun
/**
 * Accelerated, in-process benchmark.
 *
 * This workload writes as fast as possible through the real telemetry service,
 * then measures the real query services. It is useful for comparing revisions
 * and spotting regressions. It is not a capacity guarantee: real agents arrive
 * over WebSockets, at collection intervals, with concurrent reads and WAL
 * checkpointing.
 */
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { createTestContext, enrollMachine, snapshot } from '../tests/helpers.ts'

const MACHINES = Number(Bun.env.BENCH_MACHINES ?? 20)
const SAMPLES = Number(Bun.env.BENCH_SAMPLES ?? 1000)
const QUERY_ITERATIONS = Number(Bun.env.BENCH_QUERY_ITERATIONS ?? 7)
const LABEL = Bun.env.BENCH_LABEL ?? null
if (!Number.isInteger(MACHINES) || MACHINES < 1) throw new Error('BENCH_MACHINES must be >= 1')
if (!Number.isInteger(SAMPLES) || SAMPLES < 1) throw new Error('BENCH_SAMPLES must be >= 1')

const context = createTestContext()
const machineIds = Array.from({ length: MACHINES }, () => enrollMachine(context, true).machineId)
const now = Date.now()
const start = now - SAMPLES * 5_000
const baseSnapshot = snapshot()
const rssBefore = process.memoryUsage().rss
const started = performance.now()
const batchTimes: number[] = []
let accepted = 0

for (let index = 0; index < SAMPLES; index += 1) {
  const observedAt = start + index * 5_000
  const batchStarted = performance.now()
  for (const machineId of machineIds) {
    const ctx = {
      machineId,
      bootId: randomUUID(),
      sessionId: randomUUID(),
      receivedAt: now,
      currentSessionId: null,
    }
    const result = context.services.telemetry.ingest(ctx, index + 1, observedAt, {
      ...baseSnapshot,
      cpu: {
        ...baseSnapshot.cpu,
        usagePct: 10 + (index % 60),
        userPct: (10 + (index % 60)) * 0.6,
        systemPct: (10 + (index % 60)) * 0.3,
      },
      network: [
        {
          interface: 'eth0',
          rxBytes: index * 100_000,
          txBytes: index * 40_000,
          rxPackets: index * 100,
          txPackets: index * 40,
          rxErrors: 0,
          txErrors: 0,
          rxDropped: 0,
          txDropped: 0,
          rxBps: 20_000,
          txBps: 8_000,
          linkUp: true,
          speedMbps: 1000,
          addresses: ['10.0.0.2'],
          classification: 'ethernet',
        },
      ],
    })
    if (result.accepted) accepted += 1
  }
  batchTimes.push(performance.now() - batchStarted)
}
const ingestMs = performance.now() - started
const rssAfter = process.memoryUsage().rss
const database = databaseSize(context.services.config.databasePath)
const historyEnd = start + (SAMPLES - 1) * 5_000

function percentile(sorted: number[], value: number): number {
  if (sorted.length === 0) return 0
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((value / 100) * sorted.length) - 1),
  )
  return sorted[index] as number
}

function stats(values: number[]): { p50: number; p95: number; p99: number; max: number } {
  const sorted = [...values].sort((a, b) => a - b)
  return {
    p50: round(percentile(sorted, 50)),
    p95: round(percentile(sorted, 95)),
    p99: round(percentile(sorted, 99)),
    max: round(sorted.at(-1) ?? 0),
  }
}

function round(value: number): number {
  return Math.round(value * 100) / 100
}

function databaseSize(path: string): { bytes: number; walBytes: number } {
  const size = (file: string): number => {
    try {
      return statSync(file).size
    } catch {
      return 0
    }
  }
  return { bytes: size(path), walBytes: size(`${path}-wal`) }
}

async function measure(fn: () => unknown | Promise<unknown>): Promise<number[]> {
  const timings: number[] = []
  await fn()
  for (let index = 0; index < QUERY_ITERATIONS; index += 1) {
    const queryStarted = performance.now()
    await fn()
    timings.push(performance.now() - queryStarted)
  }
  return timings
}

const perSnapshotMicroseconds = batchTimes.map((ms) => (ms / MACHINES) * 1000)
const history1h = await measure(() =>
  context.services.analytics.history(machineIds[0] ?? '', historyEnd - 3_600_000, historyEnd, '5s'),
)
const history24h = await measure(() =>
  context.services.analytics.history(
    machineIds[0] ?? '',
    historyEnd - 86_400_000,
    historyEnd,
    '5s',
  ),
)
const overview = await measure(() => context.services.analytics.overview())
const networkUsage = await measure(() =>
  context.services.analytics.networkUsage({
    machineId: machineIds[0],
    from: historyEnd - 86_400_000,
    to: historyEnd,
    hourly: true,
  }),
)
const latencyMatrix = await measure(() => context.services.latency.matrix())
const databaseAfterQueries = databaseSize(context.services.config.databasePath)

const rollupStarted = performance.now()
const rollup = await context.services.aggregation.run(historyEnd)
const rollupMs = performance.now() - rollupStarted
const retentionStarted = performance.now()
const retention = await context.services.retention.run(historyEnd)
const retentionMs = performance.now() - retentionStarted
const databaseAfterRollup = databaseSize(context.services.config.databasePath)
const rssFinal = process.memoryUsage().rss

const history1hResult = context.services.analytics.history(
  machineIds[0] ?? '',
  historyEnd - 3_600_000,
  historyEnd,
  '5s',
)
const history24hResult = context.services.analytics.history(
  machineIds[0] ?? '',
  historyEnd - 86_400_000,
  historyEnd,
  '5s',
)

const result = {
  generatedAt: new Date().toISOString(),
  label: LABEL,
  environment: {
    bun: Bun.version,
    platform: process.platform,
    arch: process.arch,
    cpus: navigator.hardwareConcurrency,
    sqlite: context.runtime.sqlite.query('select sqlite_version() as v').get(),
  },
  workload: {
    machines: MACHINES,
    samplesPerMachine: SAMPLES,
    snapshots: MACHINES * SAMPLES,
    accepted,
    queryIterations: QUERY_ITERATIONS,
  },
  ingestion: {
    totalMs: round(ingestMs),
    snapshotsPerSecond: Math.round(accepted / (ingestMs / 1000)),
    microsecondsPerSnapshot: round((ingestMs * 1000) / Math.max(1, accepted)),
    perSnapshotLatencyMicroseconds: stats(perSnapshotMicroseconds),
    batchLatencyMs: stats(batchTimes),
  },
  database: {
    bytes: databaseAfterQueries.bytes,
    walBytes: databaseAfterQueries.walBytes,
    totalBytes: databaseAfterQueries.bytes + databaseAfterQueries.walBytes,
    bytesPerSnapshot: Math.round(
      (databaseAfterQueries.bytes + databaseAfterQueries.walBytes) / Math.max(1, accepted),
    ),
    afterRollupBytes: databaseAfterRollup.bytes,
    afterRollupWalBytes: databaseAfterRollup.walBytes,
    afterRollupTotalBytes: databaseAfterRollup.bytes + databaseAfterRollup.walBytes,
    rawAtStart: database.bytes,
  },
  queries: {
    history1hPoints: history1hResult.cpu.length,
    history1hMs: stats(history1h),
    history24hPoints: history24hResult.cpu.length,
    history24hMs: stats(history24h),
    overviewMs: stats(overview),
    networkUsageMs: stats(networkUsage),
    latencyMatrixMs: stats(latencyMatrix),
  },
  maintenance: {
    rollupMs: round(rollupMs),
    rollupProcessed: rollup.processed,
    retentionMs: round(retentionMs),
    retentionDeleted: retention.rawDeleted + retention.rollupsDeleted,
  },
  rss: {
    beforeMb: Math.round(rssBefore / 1024 / 1024),
    afterIngestMb: Math.round(rssAfter / 1024 / 1024),
    finalMb: Math.round(rssFinal / 1024 / 1024),
    deltaMb: Math.round((rssFinal - rssBefore) / 1024 / 1024),
  },
}
console.log(JSON.stringify(result, null, 2))
context.close()
