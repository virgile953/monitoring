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
})
