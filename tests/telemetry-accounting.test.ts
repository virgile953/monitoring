import { afterEach, describe, expect, test } from 'bun:test'
import {
  liveRates,
  splitByHour,
  usageTargets,
} from '../apps/server/src/services/telemetry/network-accounting.ts'
import {
  decideProcessPersistence,
  selectProcessHistory,
} from '../apps/server/src/services/telemetry/process-history.ts'
import {
  networkInterfaces,
  networkState,
  networkUsageDaily,
  networkUsageHourly,
} from '../packages/database/src/index.ts'
import { createTestContext, enrollMachine, snapshot, type TestContext } from './helpers.ts'

const HOUR = 3_600_000
const MINUTE = 60_000

function iface(
  name: string,
  classification: 'ethernet' | 'public-vps' | 'wireless' | 'tailscale' | 'docker' | 'loopback',
  rxBytes = 0,
  txBytes = 0,
) {
  return {
    interface: name,
    rxBytes,
    txBytes,
    rxPackets: rxBytes / 1000,
    txPackets: txBytes / 1000,
    rxErrors: 0,
    txErrors: 0,
    rxDropped: 0,
    txDropped: 0,
    rxBps: 0,
    txBps: 0,
    linkUp: true,
    speedMbps: null,
    addresses: [],
    classification,
  }
}

describe('network accounting selection and bucketing', () => {
  test('splits a counter delta proportionally across hour boundaries', () => {
    const start = HOUR + 30 * MINUTE
    const end = 2 * HOUR + 15 * MINUTE
    expect(splitByHour(start, end)).toEqual([
      { start: HOUR, ratio: 2 / 3, duration: 30 * MINUTE },
      { start: 2 * HOUR, ratio: 1 / 3, duration: 15 * MINUTE },
    ])
  })

  test('keeps an exact hour boundary in one bucket and ignores empty spans', () => {
    expect(splitByHour(HOUR, 2 * HOUR)).toEqual([{ start: HOUR, ratio: 1, duration: HOUR }])
    expect(splitByHour(HOUR, HOUR)).toEqual([])
    expect(splitByHour(HOUR, HOUR - 1)).toEqual([])
  })

  test('prefers administrator selection and otherwise one authoritative physical interface', () => {
    const network = [
      iface('eth0', 'ethernet', 100, 100),
      iface('eth1', 'ethernet', 900, 900),
      iface('tailscale0', 'tailscale', 5000, 5000),
      iface('docker0', 'docker', 9000, 9000),
    ]
    expect(usageTargets(['docker0'], network)).toEqual(['docker0'])
    expect(usageTargets([], network)).toEqual(['eth1'])
    expect(usageTargets([], [iface('tailscale0', 'tailscale', 1, 1)])).toEqual(['tailscale0'])
    expect(usageTargets([], [iface('docker0', 'docker', 1, 1)])).toEqual([])
  })

  test('sums live rates for the accounting interface with the documented fallbacks', () => {
    const network = [
      { ...iface('eth0', 'ethernet'), rxBps: 100, txBps: 10 },
      { ...iface('eth1', 'ethernet'), rxBps: 200, txBps: 20 },
      { ...iface('tailscale0', 'tailscale'), rxBps: 300, txBps: 30 },
      { ...iface('lo', 'loopback'), rxBps: 999, txBps: 999 },
    ]
    expect(liveRates(['eth1'], network)).toEqual({ rx: 200, tx: 20 })
    expect(liveRates([], network)).toEqual({ rx: 300, tx: 30 })
    expect(
      liveRates(
        [],
        network.filter((row) => row.classification !== 'tailscale'),
      ),
    ).toEqual({
      rx: 300,
      tx: 30,
    })
    expect(liveRates([], [network[3]!])).toEqual({ rx: 0, tx: 0 })
  })
})

describe('process history policy', () => {
  test('persists the first report and then throttles state and history independently', () => {
    expect(decideProcessPersistence(null, null, 1000)).toEqual({
      stale: false,
      persistHistory: true,
      persistState: true,
      lastHistoryAt: 1000,
    })
    expect(
      decideProcessPersistence({ observedAt: 1000, lastHistoryAt: 1000 }, null, 17_000),
    ).toEqual({
      stale: false,
      persistHistory: false,
      persistState: true,
      lastHistoryAt: 1000,
    })
    expect(decideProcessPersistence({ observedAt: 1000, lastHistoryAt: 1000 }, null, 5000)).toEqual(
      {
        stale: false,
        persistHistory: false,
        persistState: false,
        lastHistoryAt: 1000,
      },
    )
    expect(
      decideProcessPersistence({ observedAt: 1000, lastHistoryAt: 1000 }, null, 61_000),
    ).toEqual({
      stale: false,
      persistHistory: true,
      persistState: true,
      lastHistoryAt: 61_000,
    })
  })

  test('rejects reports older than durable or in-memory state', () => {
    expect(decideProcessPersistence({ observedAt: 5000, lastHistoryAt: 1000 }, 5000, 4000)).toEqual(
      {
        stale: true,
        persistHistory: false,
        persistState: false,
        lastHistoryAt: 1000,
      },
    )
    expect(decideProcessPersistence(null, 9000, 8000).stale).toBe(true)
  })

  test('bounds history to a deduplicated union of busiest and largest processes', () => {
    const process = (pid: number, cpuPct: number, memoryBytes: number) => ({
      pid,
      startedAt: 1,
      name: `proc-${pid}`,
      command: `cmd-${pid}`,
      state: 'S',
      threads: 1,
      cpuPct,
      cpuLazyPct: 0,
      memoryBytes,
      memoryPct: 0,
    })
    const incoming = Array.from({ length: 40 }, (_, index) =>
      process(index, index < 24 ? 100 - index : 1, index >= 16 ? 1000 + index : 1),
    )
    const selected = selectProcessHistory(incoming)
    expect(selected.length).toBeLessThanOrEqual(48)
    expect(selected.some((row) => row.pid === 0)).toBe(true)
    expect(selected.some((row) => row.pid === 39)).toBe(true)
    expect(new Set(selected.map((row) => row.pid)).size).toBe(selected.length)
  })
})

describe('network accounting persistence boundaries', () => {
  let context: TestContext
  afterEach(() => context?.close())

  function setup() {
    context = createTestContext()
    const enrolled = enrollMachine(context)
    const base = Math.floor(Date.now() / HOUR) * HOUR
    context.runtime.db
      .insert(networkInterfaces)
      .values({
        machineId: enrolled.machineId,
        name: 'eth0',
        classification: 'ethernet',
        addresses: [],
        monitored: true,
        accounting: true,
        lastSeenAt: base,
      })
      .run()
    const ingest = (sequence: number, observedAt: number, rx: number, bootId = 'boot-1') =>
      context.services.telemetry.ingest(
        {
          machineId: enrolled.machineId,
          bootId,
          sessionId: 'session-1',
          receivedAt: base + 2 * HOUR,
          currentSessionId: null,
        },
        sequence,
        observedAt,
        snapshot({ network: [iface('eth0', 'ethernet', rx, rx / 2)] }),
      )
    return { enrolled, base, ingest }
  }

  test('splits a cross-hour delta and records coverage and completeness', () => {
    const { base, ingest } = setup()
    const firstAt = base + HOUR - 10 * MINUTE
    const secondAt = base + HOUR + 20 * MINUTE
    ingest(1, firstAt, 1000)
    ingest(2, secondAt, 2200)
    const hours = context.runtime.db
      .select()
      .from(networkUsageHourly)
      .all()
      .sort((a, b) => a.bucketStart - b.bucketStart)
    expect(hours).toHaveLength(2)
    expect(hours.map((row) => row.rxBytes)).toEqual([400, 800])
    expect(hours.map((row) => row.txBytes)).toEqual([200, 400])
    expect(hours.map((row) => row.coverageMs)).toEqual([10 * MINUTE, 20 * MINUTE])
    expect(hours.every((row) => row.incomplete)).toBe(true)
    const day = context.runtime.db.select().from(networkUsageDaily).get()
    expect(day?.rxBytes).toBe(1200)
  })

  test('does not rewind the accounting cursor for a late sample', () => {
    const { base, ingest } = setup()
    ingest(1, base + 10 * MINUTE, 1000)
    ingest(2, base + 20 * MINUTE, 2000)
    ingest(3, base + 15 * MINUTE, 500)
    expect(context.runtime.db.select().from(networkUsageHourly).all()).toHaveLength(1)
    expect(context.runtime.db.select().from(networkUsageHourly).get()?.rxBytes).toBe(1000)
    expect(context.runtime.db.select().from(networkState).get()?.lastRxBytes).toBe(2000)
  })

  test('marks the current bucket incomplete when counters reset', () => {
    const { base, ingest } = setup()
    ingest(1, base + 10 * MINUTE, 1000)
    ingest(2, base + 20 * MINUTE, 2000)
    ingest(3, base + 30 * MINUTE, 10, 'boot-2')
    const state = context.runtime.db.select().from(networkState).get()
    expect(state?.resets).toBe(1)
    expect(context.runtime.db.select().from(networkUsageHourly).get()?.incomplete).toBe(true)
    expect(context.runtime.db.select().from(networkUsageDaily).get()?.incomplete).toBe(true)
  })

  test('records clean coverage for a short interval', () => {
    const { base, ingest } = setup()
    ingest(1, base + 10 * MINUTE, 1000)
    ingest(2, base + 10 * MINUTE + 30_000, 2000)
    const hour = context.runtime.db.select().from(networkUsageHourly).get()
    expect(hour?.incomplete).toBe(false)
    expect(hour?.coverageMs).toBe(30_000)
    // The first sample only establishes the accounting cursor.
    expect(hour?.sampleCount).toBe(1)
  })
})
