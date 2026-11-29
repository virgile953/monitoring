import { afterEach, describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import {
  machines,
  networkInterfaces,
  networkUsageHourly,
  telemetrySnapshots,
} from '../packages/database/src/index.ts'
import { createTestContext, enrollMachine, snapshot, type TestContext } from './helpers.ts'

function network(rxBytes: number, txBytes: number) {
  return [
    {
      interface: 'eth0',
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
      speedMbps: 1000,
      addresses: ['192.0.2.10'],
      classification: 'ethernet' as const,
    },
  ]
}

describe('telemetry ingestion and network accounting', () => {
  let context: TestContext
  afterEach(() => context?.close())

  test('deduplicates sequence numbers and rejects stale live updates', () => {
    context = createTestContext()
    const enrolled = enrollMachine(context)
    context.runtime.db
      .insert(networkInterfaces)
      .values({
        machineId: enrolled.machineId,
        name: 'eth0',
        classification: 'ethernet',
        addresses: [],
        monitored: true,
        accounting: true,
        lastSeenAt: Date.now(),
      })
      .run()
    const now = Date.now()
    const ctx = {
      machineId: enrolled.machineId,
      bootId: 'boot-1',
      sessionId: 'session-1',
      receivedAt: now,
      currentSessionId: null,
    }
    const first = context.services.telemetry.ingest(
      ctx,
      1,
      now - 10_000,
      snapshot({ network: network(1000, 500) }),
    )
    expect(first.accepted).toBe(true)
    const duplicate = context.services.telemetry.ingest(
      ctx,
      1,
      now - 10_000,
      snapshot({ network: network(1000, 500) }),
    )
    expect(duplicate.duplicate).toBe(true)
    const second = context.services.telemetry.ingest(
      ctx,
      2,
      now,
      snapshot({ cpu: { ...snapshot().cpu, usagePct: 42 }, network: network(2000, 1000) }),
    )
    expect(second.accepted).toBe(true)
    // A delayed historical sample must not overwrite newer live state.
    const late = context.services.telemetry.ingest(
      ctx,
      3,
      now - 5000,
      snapshot({ cpu: { ...snapshot().cpu, usagePct: 99 }, network: network(1500, 700) }),
    )
    expect(late.accepted).toBe(true)
    const machine = context.runtime.db
      .select()
      .from(machines)
      .where(eq(machines.id, enrolled.machineId))
      .get()
    expect(machine?.cpuPct).toBe(42)
    expect(machine?.status).toBe('online')
    expect(context.runtime.db.select().from(telemetrySnapshots).all()).toHaveLength(3)
  })

  test('accumulates hourly network usage and ignores counter resets', () => {
    context = createTestContext()
    const enrolled = enrollMachine(context)
    context.runtime.db
      .insert(networkInterfaces)
      .values({
        machineId: enrolled.machineId,
        name: 'eth0',
        classification: 'ethernet',
        addresses: [],
        monitored: true,
        accounting: true,
        lastSeenAt: Date.now(),
      })
      .run()
    const now = Date.now()
    const base = {
      machineId: enrolled.machineId,
      sessionId: 'session-1',
      receivedAt: now,
      currentSessionId: null,
    }
    context.services.telemetry.ingest(
      { ...base, bootId: 'boot-1' },
      1,
      now - 10_000,
      snapshot({ network: network(10_000, 5000) }),
    )
    context.services.telemetry.ingest(
      { ...base, bootId: 'boot-1' },
      2,
      now - 5000,
      snapshot({ network: network(14_000, 7000) }),
    )
    // Reboot: new boot id and counters restart. Must not produce a multi-TB spike.
    context.services.telemetry.ingest(
      { ...base, bootId: 'boot-2' },
      3,
      now,
      snapshot({ network: network(1000, 500) }),
    )
    const usage = context.runtime.db.select().from(networkUsageHourly).all()
    const rx = usage.reduce((sum, row) => sum + row.rxBytes, 0)
    const tx = usage.reduce((sum, row) => sum + row.txBytes, 0)
    expect(rx).toBe(4000)
    expect(tx).toBe(2000)
  })

  test('rejects sessions that do not match the authenticated WebSocket session', () => {
    context = createTestContext()
    const enrolled = enrollMachine(context)
    const result = context.services.telemetry.ingest(
      {
        machineId: enrolled.machineId,
        bootId: 'boot',
        sessionId: 'attacker-session',
        receivedAt: Date.now(),
        currentSessionId: 'real-session',
      },
      1,
      Date.now(),
      snapshot(),
    )
    expect(result.accepted).toBe(false)
    expect(result.reason).toBe('session_mismatch')
  })
})
