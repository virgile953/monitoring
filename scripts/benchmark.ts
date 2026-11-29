#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { createTestContext, enrollMachine, snapshot } from '../tests/helpers.ts'

const MACHINES = Number(Bun.env.BENCH_MACHINES ?? 20)
const SAMPLES = Number(Bun.env.BENCH_SAMPLES ?? 1000)
const context = createTestContext()
const machines = Array.from({ length: MACHINES }, () => enrollMachine(context, true).machineId)
const now = Date.now()
const start = now - SAMPLES * 5_000
const rssBefore = process.memoryUsage().rss
const started = performance.now()
let accepted = 0

for (let index = 0; index < SAMPLES; index += 1) {
  const observedAt = start + index * 5_000
  for (const machineId of machines) {
    const ctx = {
      machineId,
      bootId: randomUUID(),
      sessionId: randomUUID(),
      receivedAt: now,
      currentSessionId: null,
    }
    const result = context.services.telemetry.ingest(
      ctx,
      index + 1,
      observedAt,
      snapshot({
        cpu: { ...snapshot().cpu, usagePct: 10 + (index % 60) },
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
      }),
    )
    if (result.accepted) accepted += 1
  }
}
const ingestMs = performance.now() - started
const rssAfter = process.memoryUsage().rss
const page = context.runtime.sqlite.query('PRAGMA page_count').get() as { page_count: number }
const pageSize = context.runtime.sqlite.query('PRAGMA page_size').get() as { page_size: number }
const databaseBytes = page.page_count * pageSize.page_size

const queryStart = performance.now()
const history = context.services.analytics.history(machines[0] ?? '', now - 3_600_000, now, '5s')
const queryMs = performance.now() - queryStart
const queryStartLong = performance.now()
const history24 = context.services.analytics.history(machines[0] ?? '', now - 86_400_000, now, '5s')
const query24Ms = performance.now() - queryStartLong
const overviewStart = performance.now()
context.services.analytics.overview()
const overviewMs = performance.now() - overviewStart

const result = {
  generatedAt: new Date().toISOString(),
  environment: {
    bun: Bun.version,
    platform: process.platform,
    arch: process.arch,
    cpus: navigator.hardwareConcurrency,
  },
  workload: { machines: MACHINES, snapshots: MACHINES * SAMPLES, accepted },
  ingestion: {
    totalMs: Math.round(ingestMs),
    snapshotsPerSecond: Math.round(accepted / (ingestMs / 1000)),
    microsecondsPerSnapshot: Math.round((ingestMs * 1000) / Math.max(1, accepted)),
  },
  database: {
    bytes: databaseBytes,
    bytesPerSnapshot: Math.round(databaseBytes / Math.max(1, accepted)),
    projected20Machines365Days: null,
  },
  queries: {
    history1hPoints: history.cpu.length,
    history1hMs: Number(queryMs.toFixed(2)),
    history24hPoints: history24.cpu.length,
    history24hMs: Number(query24Ms.toFixed(2)),
    overviewMs: Number(overviewMs.toFixed(2)),
  },
  rss: {
    beforeMb: Math.round(rssBefore / 1024 / 1024),
    afterMb: Math.round(rssAfter / 1024 / 1024),
    deltaMb: Math.round((rssAfter - rssBefore) / 1024 / 1024),
  },
}
console.log(JSON.stringify(result, null, 2))
context.close()
