import { afterEach, describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import {
  isEligibleMachine,
  isExpectedOffline,
  isTailscaleAddress,
  latencyResolution,
  offsetFor,
  staleAfterMs,
  tailscaleIpv4,
  validateTargetInput,
} from '../apps/server/src/services/latency/policy.ts'
import { emptyLatencyCell, latencyCell } from '../apps/server/src/services/latency/views.ts'
import { LatencyError } from '../apps/server/src/services/latency.ts'
import { machines } from '../packages/database/src/index.ts'
import { createTestContext, enrollMachine, type TestContext } from './helpers.ts'

const source = '11111111-1111-4111-8111-111111111111'
const target = '22222222-2222-4222-8222-222222222222'

function valid(overrides: Partial<Parameters<typeof validateTargetInput>[0]> = {}) {
  return {
    sourceMachineId: source,
    targetMachineId: target,
    transport: 'tailscale',
    method: 'tailscale',
    address: '100.64.0.2',
    ...overrides,
  }
}

describe('latency target policy', () => {
  test('normalizes a valid target and nulls ports for non-TCP methods', () => {
    expect(validateTargetInput(valid())).toEqual({
      transport: 'tailscale',
      method: 'tailscale',
      address: '100.64.0.2',
      port: null,
    })
    expect(
      validateTargetInput(
        valid({ transport: 'public', method: 'tcp', port: 443, address: '8.8.8.8' }),
      ),
    ).toEqual({ transport: 'public', method: 'tcp', address: '8.8.8.8', port: 443 })
  })

  test('rejects invalid transports, methods, address classes and ports', () => {
    const rejects = (
      overrides: Partial<Parameters<typeof validateTargetInput>[0]>,
      code: string,
    ) => {
      try {
        validateTargetInput(valid(overrides))
        throw new Error('expected rejection')
      } catch (error) {
        expect(error).toBeInstanceOf(LatencyError)
        expect((error as LatencyError).code).toBe(code)
      }
    }
    rejects({ targetMachineId: source }, 'invalid_target')
    rejects({ transport: 'internet' }, 'invalid_transport')
    rejects({ method: 'udp' }, 'invalid_method')
    rejects({ address: 'not-an-ip' }, 'invalid_address')
    rejects(
      { address: '169.254.169.254', transport: 'public', method: 'tcp', port: 80 },
      'blocked_target',
    )
    rejects({ transport: 'lan', address: '8.8.8.8' }, 'address_not_private')
    rejects({ transport: 'tailscale', address: '10.0.0.1' }, 'address_not_tailscale')
    rejects({ transport: 'tailscale', method: 'icmp', address: '8.8.8.8' }, 'address_not_private')
    rejects({ method: 'tcp' }, 'invalid_port')
    rejects({ method: 'tcp', port: 70000 }, 'invalid_port')
    rejects({ port: 443 }, 'invalid_port')
  })

  test('recognizes eligible machines, expected offline policies and tailnet addresses', () => {
    expect(isEligibleMachine({ monitoringEnabled: true, status: 'online' })).toBe(true)
    for (const status of ['pending', 'disabled', 'maintenance']) {
      expect(isEligibleMachine({ monitoringEnabled: true, status })).toBe(false)
    }
    expect(isEligibleMachine({ monitoringEnabled: false, status: 'online' })).toBe(false)
    expect(isExpectedOffline('desktop')).toBe(true)
    expect(isExpectedOffline('always-online')).toBe(false)
    expect(isExpectedOffline('maintenance')).toBe(false)
    expect(isTailscaleAddress('100.64.0.1')).toBe(true)
    expect(isTailscaleAddress('100.128.0.1')).toBe(false)
    expect(isTailscaleAddress('fd7a:115c:a1e0::1')).toBe(true)
    expect(tailscaleIpv4('100.64.0.1')).toBe('100.64.0.1')
    expect(tailscaleIpv4('10.0.0.1')).toBeNull()
    expect(tailscaleIpv4('100.100.100.200')).toBeNull()
    expect(tailscaleIpv4('fd7a:115c:a1e0::1')).toBeNull()
  })

  test('selects history resolution and a bounded stale threshold', () => {
    expect(latencyResolution('auto', 3_600_000)).toBe('raw')
    expect(latencyResolution(undefined, 6 * 3_600_000)).toBe('raw')
    expect(latencyResolution(undefined, 6 * 3_600_000 + 1)).toBe('5m')
    expect(latencyResolution(undefined, 2 * 86_400_000)).toBe('5m')
    expect(latencyResolution(undefined, 2 * 86_400_000 + 1)).toBe('1h')
    expect(latencyResolution(undefined, 30 * 86_400_000)).toBe('1h')
    expect(latencyResolution(undefined, 31 * 86_400_000)).toBe('1d')
    expect(latencyResolution('5m', 1000)).toBe('5m')
    expect(staleAfterMs(10)).toBe(180_000)
    expect(staleAfterMs(100)).toBe(300_000)
  })

  test('assigns deterministic, directional offsets within an hour', () => {
    expect(offsetFor(source, target)).toBe(offsetFor(source, target))
    expect(offsetFor(source, target)).toBeGreaterThanOrEqual(0)
    expect(offsetFor(source, target)).toBeLessThan(3600)
    expect(offsetFor(source, target)).not.toBe(offsetFor(target, source))
  })
})

describe('latency cell projection', () => {
  const row = {
    sourceMachineId: source,
    targetMachineId: target,
    transport: 'tailscale',
    method: 'tailscale',
    address: '100.64.0.2',
    observedAt: 1000,
    receivedAt: 1100,
    minRttMs: 1,
    avgRttMs: 2,
    maxRttMs: 3,
    jitterMs: 0.1,
    packetLossPct: 0,
    probeCount: 5,
    successCount: 5,
    reachable: true,
    directConnection: true,
    relayed: false,
    error: null,
    lastSuccessAt: 1000,
    lastAttemptAt: 1000,
  }

  test('maps a current row and marks stale and unsupported explicitly', () => {
    expect(latencyCell(row, 180_000, 181_001).stale).toBe(true)
    expect(latencyCell(row, 180_000, 1000).stale).toBe(false)
    expect(latencyCell({ ...row, error: 'Unsupported method' }, 180_000).unsupported).toBe(true)
    expect(latencyCell({ ...row, configured: false }, 180_000).configured).toBe(false)
  })

  test('builds a missing cell without pretending a measurement exists', () => {
    const cell = emptyLatencyCell(source, target, true)
    expect(cell.avgRttMs).toBeNull()
    expect(cell.reachable).toBeNull()
    expect(cell.configured).toBe(true)
    expect(cell.stale).toBe(false)
  })
})

describe('directional latency matrix', () => {
  let context: TestContext
  afterEach(() => context?.close())

  function setup() {
    context = createTestContext()
    const a = enrollMachine(context)
    const b = enrollMachine(context)
    const c = enrollMachine(context)
    context.services.db
      .update(machines)
      .set({ ipAddresses: ['100.64.0.1'] })
      .where(eq(machines.id, a.machineId))
      .run()
    context.services.db
      .update(machines)
      .set({ ipAddresses: ['100.64.0.2'] })
      .where(eq(machines.id, b.machineId))
      .run()
    context.services.db
      .update(machines)
      .set({ ipAddresses: ['100.64.0.3'] })
      .where(eq(machines.id, c.machineId))
      .run()
    const add = (from: string, to: string, address: string) =>
      context.services.latency.addTarget({
        sourceMachineId: from,
        targetMachineId: to,
        transport: 'tailscale',
        method: 'tailscale',
        address,
        actor: 'admin',
      })
    add(a.machineId, b.machineId, '100.64.0.2')
    add(a.machineId, c.machineId, '100.64.0.3')
    add(b.machineId, a.machineId, '100.64.0.1')
    return { a, b, c }
  }

  function report(
    from: string,
    targetId: string,
    address: string,
    avgRttMs: number,
    observedAt = Date.now(),
  ) {
    return context.services.latency.ingest(
      from,
      {
        type: 'latency_report',
        bootId: 'boot',
        sessionId: 'session',
        batchId: crypto.randomUUID(),
        observedAt,
        measurements: [
          {
            targetMachineId: targetId,
            transport: 'tailscale',
            method: 'tailscale',
            address,
            observedAt,
            minRttMs: avgRttMs - 1,
            avgRttMs,
            maxRttMs: avgRttMs + 1,
            jitterMs: 0.5,
            packetLossPct: 0,
            probeCount: 5,
            successCount: 5,
            reachable: true,
            directConnection: true,
            relayed: false,
            error: null,
          },
        ],
      },
      'session',
    )
  }

  test('keeps asymmetric directions independent and reports missing pairs as unconfigured', () => {
    const { a, b, c } = setup()
    expect(report(a.machineId, b.machineId, '100.64.0.2', 10)).toEqual({ accepted: 1, rejected: 0 })
    expect(report(b.machineId, a.machineId, '100.64.0.1', 30)).toEqual({ accepted: 1, rejected: 0 })
    const matrix = context.services.latency.matrix({ transport: 'tailscale' })
    const forward = matrix.cells.find(
      (cell) => cell.sourceMachineId === a.machineId && cell.targetMachineId === b.machineId,
    )
    const reverse = matrix.cells.find(
      (cell) => cell.sourceMachineId === b.machineId && cell.targetMachineId === a.machineId,
    )
    const missing = matrix.cells.find(
      (cell) => cell.sourceMachineId === b.machineId && cell.targetMachineId === c.machineId,
    )
    expect(forward?.avgRttMs).toBe(10)
    expect(reverse?.avgRttMs).toBe(30)
    expect(missing).toEqual(emptyLatencyCell(b.machineId, c.machineId, false))
    expect(context.services.latency.targets(a.machineId)).toHaveLength(2)
    expect(context.services.latency.targets(b.machineId)).toHaveLength(1)
  })

  test('marks old measurements stale without discarding their values', () => {
    const { a, b } = setup()
    report(a.machineId, b.machineId, '100.64.0.2', 12, Date.now() - 10 * 60_000)
    const cell = context.services.latency
      .matrix({ transport: 'tailscale' })
      .cells.find(
        (row) => row.sourceMachineId === a.machineId && row.targetMachineId === b.machineId,
      )
    expect(cell?.avgRttMs).toBe(12)
    expect(cell?.stale).toBe(true)
  })

  test('rejects measurements for disabled or unknown targets and future timestamps', () => {
    const { a, b } = setup()
    const target = context.services.latency
      .targets(a.machineId)
      .find((row) => row.targetMachineId === b.machineId)
    context.services.latency.setTargetEnabled(target?.id ?? '', false, 'admin')
    expect(report(a.machineId, b.machineId, '100.64.0.2', 10)).toEqual({ accepted: 0, rejected: 1 })
    expect(report(a.machineId, b.machineId, '100.64.0.2', 10, Date.now() + 10 * 60_000)).toEqual({
      accepted: 0,
      rejected: 1,
    })
    const matrix = context.services.latency.matrix({ transport: 'tailscale' })
    expect(
      matrix.cells.find(
        (cell) => cell.sourceMachineId === a.machineId && cell.targetMachineId === b.machineId,
      )?.configured,
    ).toBe(false)
  })

  test('excludes disabled and maintenance targets from the agent plan', () => {
    const { a, b, c } = setup()
    context.services.db
      .update(machines)
      .set({ status: 'disabled' })
      .where(eq(machines.id, b.machineId))
      .run()
    context.services.db
      .update(machines)
      .set({ status: 'maintenance' })
      .where(eq(machines.id, c.machineId))
      .run()
    const plan = context.services.latency.planFor(a.machineId)
    expect(plan.targets).toHaveLength(0)
    expect(plan.revision).not.toBe('disabled')
  })
})
