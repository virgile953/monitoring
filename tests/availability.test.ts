import { afterEach, describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { machines } from '../packages/database/src/index.ts'
import { createTestContext, enrollMachine, type TestContext } from './helpers.ts'

function forceStarted(service: object, now: number) {
  ;(service as unknown as { startedAt: number }).startedAt = now - 30_000
}

describe('machine availability lifecycle', () => {
  let context: TestContext
  afterEach(() => context?.close())

  test('transitions to unreachable and then offline from heartbeat age', () => {
    context = createTestContext()
    const enrolled = enrollMachine(context)
    const now = Date.now()
    context.runtime.db
      .update(machines)
      .set({
        status: 'online',
        availabilityPolicy: 'always-online',
        category: 'production-server',
        lastHeartbeatAt: now - 25_000,
        lastStatusChangeAt: now - 25_000,
      })
      .where(eq(machines.id, enrolled.machineId))
      .run()
    forceStarted(context.services.availability, now)
    context.services.availability.tick(now)
    expect(context.services.machines.getRow(enrolled.machineId)?.status).toBe('unreachable')
    context.services.availability.tick(now + 40_000)
    expect(context.services.machines.getRow(enrolled.machineId)?.status).toBe('offline')
  })

  test('on-demand workstations are expected offline and do not raise incidents', async () => {
    context = createTestContext()
    const enrolled = enrollMachine(context)
    const now = Date.now()
    context.runtime.db
      .update(machines)
      .set({
        status: 'offline',
        availabilityPolicy: 'on-demand',
        category: 'development-workstation',
        lastHeartbeatAt: now - 600_000,
        lastStatusChangeAt: now - 600_000,
      })
      .where(eq(machines.id, enrolled.machineId))
      .run()
    forceStarted(context.services.alerts, now)
    await context.services.alerts.evaluate(now)
    expect(context.services.machines.getSummary(enrolled.machineId).expectedOffline).toBe(true)
    expect(context.services.incidents.active()).toHaveLength(0)
  })

  test('unexpected always-online outage raises one incident, not one per evaluation', async () => {
    context = createTestContext()
    const enrolled = enrollMachine(context)
    const now = Date.now()
    context.runtime.db
      .update(machines)
      .set({
        status: 'offline',
        availabilityPolicy: 'always-online',
        category: 'production-server',
        lastHeartbeatAt: now - 600_000,
        lastStatusChangeAt: now - 600_000,
      })
      .where(eq(machines.id, enrolled.machineId))
      .run()
    forceStarted(context.services.alerts, now)
    await context.services.alerts.evaluate(now)
    await context.services.alerts.evaluate(now + 1000)
    const active = context.services.incidents.active()
    expect(active.filter((incident) => incident.kind === 'machine-unavailable')).toHaveLength(1)
  })

  test('does not reopen a manually resolved availability incident after cooldown expires', async () => {
    context = createTestContext()
    const enrolled = enrollMachine(context)
    const now = Date.now()
    context.runtime.db
      .update(machines)
      .set({
        status: 'offline',
        availabilityPolicy: 'always-online',
        category: 'production-server',
        lastHeartbeatAt: now - 600_000,
        lastStatusChangeAt: now - 600_000,
      })
      .where(eq(machines.id, enrolled.machineId))
      .run()
    forceStarted(context.services.alerts, now)
    await context.services.alerts.evaluate(now)
    const opened = context.services.incidents.active()
    expect(opened).toHaveLength(1)
    context.services.incidents.resolveManual(opened[0]!.id, 'admin')

    context.runtime.db
      .update(machines)
      .set({ status: 'online', lastHeartbeatAt: now, lastStatusChangeAt: now })
      .where(eq(machines.id, enrolled.machineId))
      .run()
    await context.services.alerts.evaluate(now + 1_900_000)
    expect(context.services.incidents.active()).toHaveLength(0)
  })

  test('auto-resolves an availability incident when the machine returns online', async () => {
    context = createTestContext()
    const enrolled = enrollMachine(context)
    const now = Date.now()
    context.runtime.db
      .update(machines)
      .set({
        status: 'offline',
        availabilityPolicy: 'always-online',
        category: 'production-server',
        lastHeartbeatAt: now - 600_000,
        lastStatusChangeAt: now - 600_000,
      })
      .where(eq(machines.id, enrolled.machineId))
      .run()
    forceStarted(context.services.alerts, now)
    await context.services.alerts.evaluate(now)
    const incident = context.services.incidents.active()[0]
    expect(incident).toBeTruthy()

    context.runtime.db
      .update(machines)
      .set({ status: 'online', lastHeartbeatAt: now + 1_000, lastStatusChangeAt: now + 1_000 })
      .where(eq(machines.id, enrolled.machineId))
      .run()
    await context.services.alerts.evaluate(now + 2_000)
    const resolved = context.services.incidents.get(incident!.id)
    expect(resolved?.status).toBe('resolved')
    expect(resolved?.events.some((event) => event.message.startsWith('Condition recovered'))).toBe(
      true,
    )
  })

  test('suppresses outages shorter than the standard resolution window', async () => {
    context = createTestContext()
    const enrolled = enrollMachine(context)
    const now = Date.now()
    const machine = context.runtime.db
      .select()
      .from(machines)
      .where(eq(machines.id, enrolled.machineId))
      .get()
    expect(machine?.incidentGraceSeconds).toBe(300)
    context.runtime.db
      .update(machines)
      .set({
        status: 'offline',
        availabilityPolicy: 'always-online',
        category: 'production-server',
        lastHeartbeatAt: now - 200_000,
        lastStatusChangeAt: now - 200_000,
      })
      .where(eq(machines.id, enrolled.machineId))
      .run()
    forceStarted(context.services.alerts, now)
    await context.services.alerts.evaluate(now)
    expect(context.services.incidents.active()).toHaveLength(0)
  })

  test('opens short outages as warning and escalates prolonged outages to critical', async () => {
    context = createTestContext()
    const enrolled = enrollMachine(context)
    const now = Date.now()
    context.runtime.db
      .update(machines)
      .set({
        status: 'offline',
        availabilityPolicy: 'always-online',
        category: 'production-server',
        lastHeartbeatAt: now - 400_000,
        lastStatusChangeAt: now - 400_000,
      })
      .where(eq(machines.id, enrolled.machineId))
      .run()
    forceStarted(context.services.alerts, now)
    await context.services.alerts.evaluate(now)
    const incident = context.services.incidents.active()[0]
    expect(incident?.severity).toBe('warning')

    await context.services.alerts.evaluate(now + 300_000)
    const escalated = context.services.incidents.get(incident!.id)
    expect(escalated?.severity).toBe('critical')
    expect(escalated?.events.some((event) => event.type === 'escalated')).toBe(true)
  })
})
