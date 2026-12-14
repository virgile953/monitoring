import type { AppDatabase } from '@monitoring/database'
import {
  networkInterfaces,
  networkState,
  networkUsageDaily,
  networkUsageHourly,
} from '@monitoring/database'
import type { TelemetrySnapshot } from '@monitoring/protocol'
import { HOUR } from '@monitoring/shared'
import { and, eq, sql } from 'drizzle-orm'

type NetworkSample = TelemetrySnapshot['network'][number]
type Tx = Parameters<Parameters<AppDatabase['transaction']>[0]>[0]

const USAGE_CLASSIFICATIONS = ['ethernet', 'public-vps', 'wireless'] as const

export interface NetworkUsageContext {
  machineId: string
  bootId: string
  sessionId: string
  observedAt: number
}

/** Interfaces explicitly selected by an administrator for network accounting. */
export function accountingInterfaceNames(db: AppDatabase, machineId: string): string[] {
  return db
    .select({ name: networkInterfaces.name })
    .from(networkInterfaces)
    .where(and(eq(networkInterfaces.machineId, machineId), eq(networkInterfaces.accounting, true)))
    .all()
    .map((row) => row.name)
}

/**
 * Without an administrator selection, account one authoritative physical
 * interface. This avoids double counting bridged, virtual and Tailscale
 * interfaces.
 */
export function usageTargets(accounting: string[], network: NetworkSample[]): string[] {
  if (accounting.length) return accounting
  const eligible = network.filter((iface) =>
    USAGE_CLASSIFICATIONS.includes(iface.classification as (typeof USAGE_CLASSIFICATIONS)[number]),
  )
  const candidates = eligible.length
    ? eligible
    : network.filter((iface) => iface.classification === 'tailscale')
  const primary = candidates.sort((a, b) => b.rxBytes + b.txBytes - (a.rxBytes + a.txBytes))[0]
  return primary ? [primary.interface] : []
}

/** Live rates follow the same authoritative interface selection as accounting. */
export function liveRates(
  accounting: string[],
  network: NetworkSample[],
): { rx: number; tx: number } {
  let selected =
    accounting.length > 0
      ? network.filter((iface) => accounting.includes(iface.interface))
      : network.filter((iface) =>
          USAGE_CLASSIFICATIONS.includes(
            iface.classification as (typeof USAGE_CLASSIFICATIONS)[number],
          ),
        )
  if (!selected.length) {
    selected = network.filter((iface) => iface.classification === 'tailscale')
  }
  if (!selected.length) {
    selected = network.filter((iface) => iface.classification !== 'loopback')
  }
  return {
    rx: selected.reduce((sum, iface) => sum + (iface.rxBps ?? 0), 0),
    tx: selected.reduce((sum, iface) => sum + (iface.txBps ?? 0), 0),
  }
}

/**
 * Advance the durable accounting cursor for one interface and add the counter
 * delta to the hourly and daily buckets. Runs inside the ingestion transaction.
 */
export function recordNetworkUsage(tx: Tx, ctx: NetworkUsageContext, iface: NetworkSample): void {
  const state = tx
    .select()
    .from(networkState)
    .where(
      and(eq(networkState.machineId, ctx.machineId), eq(networkState.interface, iface.interface)),
    )
    .get()
  const reset =
    !state ||
    state.lastBootId !== ctx.bootId ||
    state.lastSessionId !== ctx.sessionId ||
    iface.rxBytes < state.lastRxBytes ||
    iface.txBytes < state.lastTxBytes

  if (state && ctx.observedAt <= state.lastObservedAt) {
    // Late or out-of-order sample: never rewind the accounting cursor.
    return
  }

  if (!reset && state) {
    const elapsed = ctx.observedAt - state.lastObservedAt
    const rxDelta = Math.max(0, iface.rxBytes - state.lastRxBytes)
    const txDelta = Math.max(0, iface.txBytes - state.lastTxBytes)
    const rxPackets = Math.max(0, iface.rxPackets - state.lastRxPackets)
    const txPackets = Math.max(0, iface.txPackets - state.lastTxPackets)
    const incomplete = elapsed > 120_000
    const buckets = splitByHour(state.lastObservedAt, ctx.observedAt)
    for (const bucket of buckets) {
      addHourly(tx, ctx.machineId, iface.interface, bucket.start, {
        rx: Math.round(rxDelta * bucket.ratio),
        tx: Math.round(txDelta * bucket.ratio),
        rxPackets: Math.round(rxPackets * bucket.ratio),
        txPackets: Math.round(txPackets * bucket.ratio),
        coverageMs: Math.round(bucket.duration),
        incomplete,
      })
    }
    const dayStart = Math.floor(ctx.observedAt / 86_400_000) * 86_400_000
    const dayElapsed = Math.min(elapsed, 86_400_000)
    addDaily(tx, ctx.machineId, iface.interface, dayStart, {
      rx: rxDelta,
      tx: txDelta,
      coverageMs: dayElapsed,
      incomplete,
    })
  } else if (state) {
    markIncomplete(tx, ctx.machineId, iface.interface, ctx.observedAt)
  }

  tx.insert(networkState)
    .values({
      machineId: ctx.machineId,
      interface: iface.interface,
      lastRxBytes: iface.rxBytes,
      lastTxBytes: iface.txBytes,
      lastRxPackets: iface.rxPackets,
      lastTxPackets: iface.txPackets,
      lastObservedAt: ctx.observedAt,
      lastBootId: ctx.bootId,
      lastSessionId: ctx.sessionId,
      resets: reset && state ? state.resets + 1 : 0,
      updatedAt: Date.now(),
    })
    .onConflictDoUpdate({
      target: [networkState.machineId, networkState.interface],
      set: {
        lastRxBytes: iface.rxBytes,
        lastTxBytes: iface.txBytes,
        lastRxPackets: iface.rxPackets,
        lastTxPackets: iface.txPackets,
        lastObservedAt: ctx.observedAt,
        lastBootId: ctx.bootId,
        lastSessionId: ctx.sessionId,
        resets: reset && state ? state.resets + 1 : 0,
        updatedAt: Date.now(),
      },
    })
    .run()
}

function addHourly(
  tx: Tx,
  machineId: string,
  iface: string,
  bucketStart: number,
  value: {
    rx: number
    tx: number
    rxPackets: number
    txPackets: number
    coverageMs: number
    incomplete: boolean
  },
): void {
  tx.insert(networkUsageHourly)
    .values({
      machineId,
      interface: iface,
      bucketStart,
      rxBytes: value.rx,
      txBytes: value.tx,
      rxPackets: value.rxPackets,
      txPackets: value.txPackets,
      coverageMs: value.coverageMs,
      sampleCount: 1,
      incomplete: value.incomplete,
      updatedAt: Date.now(),
    })
    .onConflictDoUpdate({
      target: [
        networkUsageHourly.machineId,
        networkUsageHourly.interface,
        networkUsageHourly.bucketStart,
      ],
      set: {
        rxBytes: sql`${networkUsageHourly.rxBytes} + ${value.rx}`,
        txBytes: sql`${networkUsageHourly.txBytes} + ${value.tx}`,
        rxPackets: sql`${networkUsageHourly.rxPackets} + ${value.rxPackets}`,
        txPackets: sql`${networkUsageHourly.txPackets} + ${value.txPackets}`,
        coverageMs: sql`${networkUsageHourly.coverageMs} + ${value.coverageMs}`,
        sampleCount: sql`${networkUsageHourly.sampleCount} + 1`,
        incomplete: value.incomplete ? true : networkUsageHourly.incomplete,
        updatedAt: Date.now(),
      },
    })
    .run()
}

function addDaily(
  tx: Tx,
  machineId: string,
  iface: string,
  dayStart: number,
  value: { rx: number; tx: number; coverageMs: number; incomplete: boolean },
): void {
  tx.insert(networkUsageDaily)
    .values({
      machineId,
      interface: iface,
      dayStart,
      rxBytes: value.rx,
      txBytes: value.tx,
      coverageMs: value.coverageMs,
      incomplete: value.incomplete,
      updatedAt: Date.now(),
    })
    .onConflictDoUpdate({
      target: [
        networkUsageDaily.machineId,
        networkUsageDaily.interface,
        networkUsageDaily.dayStart,
      ],
      set: {
        rxBytes: sql`${networkUsageDaily.rxBytes} + ${value.rx}`,
        txBytes: sql`${networkUsageDaily.txBytes} + ${value.tx}`,
        coverageMs: sql`${networkUsageDaily.coverageMs} + ${value.coverageMs}`,
        incomplete: value.incomplete ? true : networkUsageDaily.incomplete,
        updatedAt: Date.now(),
      },
    })
    .run()
}

function markIncomplete(tx: Tx, machineId: string, iface: string, observedAt: number): void {
  const hour = Math.floor(observedAt / HOUR) * HOUR
  const day = Math.floor(observedAt / 86_400_000) * 86_400_000
  tx.update(networkUsageHourly)
    .set({ incomplete: true })
    .where(
      and(
        eq(networkUsageHourly.machineId, machineId),
        eq(networkUsageHourly.interface, iface),
        eq(networkUsageHourly.bucketStart, hour),
      ),
    )
    .run()
  tx.update(networkUsageDaily)
    .set({ incomplete: true })
    .where(
      and(
        eq(networkUsageDaily.machineId, machineId),
        eq(networkUsageDaily.interface, iface),
        eq(networkUsageDaily.dayStart, day),
      ),
    )
    .run()
}

/** Split a counter delta across the hourly buckets it actually spans. */
export function splitByHour(
  start: number,
  end: number,
): Array<{ start: number; ratio: number; duration: number }> {
  const total = end - start
  if (total <= 0) return []
  const result: Array<{ start: number; ratio: number; duration: number }> = []
  let cursor = start
  let guard = 0
  while (cursor < end && guard < 24 * 366) {
    guard += 1
    const bucket = Math.floor(cursor / HOUR) * HOUR
    const boundary = bucket + HOUR
    const segmentEnd = Math.min(boundary, end)
    result.push({
      start: bucket,
      ratio: (segmentEnd - cursor) / total,
      duration: segmentEnd - cursor,
    })
    cursor = segmentEnd
  }
  return result
}
