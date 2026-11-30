import { afterEach, describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { enrollmentTokens, machineCredentials } from '../packages/database/src/index.ts'
import { createTestContext, enrollMachine, type TestContext } from './helpers.ts'

describe('enrollment and machine authentication', () => {
  let context: TestContext
  afterEach(() => context?.close())

  test('enrollment tokens are single use and issue machine credentials', () => {
    context = createTestContext()
    const result = enrollMachine(context)
    expect(result.credential.startsWith('mch_')).toBe(true)
    expect(result.credential.length).toBeGreaterThan(30)
    const auth = context.services.enrollment.authenticate(result.credential)
    expect(auth?.machineId).toBe(result.machineId)
    const machine = context.services.machines.getRow(result.machineId)
    expect(machine?.status).toBe('offline')
    expect(machine?.monitoringEnabled).toBe(true)
    const raw = context.runtime.db.select().from(machineCredentials).all()
    expect(raw).toHaveLength(1)
    expect(raw[0]?.tokenHash).not.toContain(result.credential)
  })

  test('a used token cannot enroll a second machine', () => {
    context = createTestContext()
    const token = context.services.enrollment.createToken({
      label: 'once',
      ttlSeconds: 600,
      autoApprove: true,
      createdBy: null,
    })
    const input = {
      token: token.token,
      machineId: crypto.randomUUID(),
      hostname: 'host',
      arch: 'x86_64',
      os: 'Debian',
      osVersion: '13',
      kernel: '6.1',
      agentVersion: '0.1.0',
      protocolVersion: 1,
    }
    context.services.enrollment.enroll(input)
    expect(() =>
      context.services.enrollment.enroll({ ...input, machineId: crypto.randomUUID() }),
    ).toThrow('invalid or already used')
  })

  test('expired tokens are rejected', () => {
    context = createTestContext()
    const token = context.services.enrollment.createToken({
      label: 'expired',
      ttlSeconds: 600,
      autoApprove: false,
      createdBy: null,
    })
    context.runtime.db
      .update(enrollmentTokens)
      .set({ expiresAt: Date.now() - 1000 })
      .where(eq(enrollmentTokens.id, token.id))
      .run()
    expect(() =>
      context.services.enrollment.enroll({
        token: token.token,
        machineId: crypto.randomUUID(),
        hostname: 'host',
        arch: 'x86_64',
        os: 'Debian',
        osVersion: '13',
        kernel: '6.1',
        agentVersion: '0.1.0',
        protocolVersion: 1,
      }),
    ).toThrow('expired')
  })

  test('manual tokens create pending machines and approval allows connection', () => {
    context = createTestContext()
    const result = enrollMachine(context, false)
    const pending = context.services.machines.getRow(result.machineId)
    expect(pending?.status).toBe('pending')
    expect(pending?.monitoringEnabled).toBe(false)
    context.services.machines.approve(result.machineId)
    const approved = context.services.machines.getRow(result.machineId)
    expect(approved?.status).toBe('offline')
    expect(approved?.monitoringEnabled).toBe(true)
    expect(context.services.enrollment.authenticate(result.credential)).not.toBeNull()
    expect(context.services.enrollment.revokeMachineCredentials(result.machineId)).toBe(1)
    expect(context.services.enrollment.authenticate(result.credential)).toBeNull()
  })

  test('rejects protocol mismatches', () => {
    context = createTestContext()
    const token = context.services.enrollment.createToken({
      label: 'protocol',
      ttlSeconds: 600,
      autoApprove: true,
      createdBy: null,
    })
    expect(() =>
      context.services.enrollment.enroll({
        token: token.token,
        machineId: crypto.randomUUID(),
        hostname: 'host',
        arch: 'x86_64',
        os: 'Debian',
        osVersion: '13',
        kernel: '6.1',
        agentVersion: '0.1.0',
        protocolVersion: 99,
      }),
    ).toThrow('not supported')
  })
})
