import { describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type { Step } from '../apps/server/src/modules/provisioning/lifecycle.ts'
import type { ProvisioningWorkerContext } from '../apps/server/src/services/provisioning/worker/context.ts'
import { ProvisioningJobStore } from '../apps/server/src/services/provisioning/worker/job-store.ts'
import { runOperation } from '../apps/server/src/services/provisioning/worker/operation.ts'
import { runUpdate } from '../apps/server/src/services/provisioning/worker/update.ts'
import {
  auditEvents,
  machineActionAllowlist,
  machines,
  maintenanceSuppressions,
  provisioningJobs,
  sshHostKeys,
} from '../packages/database/src/index.ts'
import { createTestContext, enrollMachine, type TestContext } from './helpers.ts'

const steps = (): Step[] => [
  { key: 'queued', label: 'Queued', status: 'pending', detail: null, at: null },
  { key: 'execute', label: 'Execute', status: 'pending', detail: null, at: null },
]

function configureManagement(context: TestContext, machineId: string): void {
  Object.assign(context.services.config, {
    operatingMode: 'provisioning',
    managementEnabled: true,
    provisioningEnabled: true,
    provisioningAllowedHosts: ['10.10.0.10'],
  })
  context.services.db
    .update(machines)
    .set({
      managementEnabled: true,
      sshHost: '10.10.0.10',
      sshPort: 22,
      sshUsername: 'deploy',
      sshCredentialRef: 'agent-deploy',
      sshHostKeyFingerprint: 'SHA256:test',
      passwordlessSudo: true,
      status: 'online',
    })
    .where(eq(machines.id, machineId))
    .run()
  context.services.db
    .insert(sshHostKeys)
    .values({
      host: '10.10.0.10',
      port: 22,
      keyType: 'ssh-ed25519',
      fingerprint: 'SHA256:test',
      publicKey: `ssh-ed25519 ${Buffer.from('test-key').toString('base64')}`,
      status: 'approved',
      approvedAt: Date.now(),
      approvedBy: 'admin',
    })
    .run()
}

function workerContext(
  context: TestContext,
  sshResults: Array<{ code: number; stdout: string; stderr: string; timedOut: boolean }> = [],
): { ctx: ProvisioningWorkerContext; calls: string[] } {
  const calls: string[] = []
  const ctx: ProvisioningWorkerContext = {
    db: context.services.db,
    config: context.services.config,
    enrollment: context.services.enrollment,
    service: context.services.provisioning,
    store: new ProvisioningJobStore(
      context.services.db,
      context.services.bus,
      context.services.logger,
    ),
    logger: context.services.logger,
    ssh: () => ({
      run: async (command) => {
        calls.push(command)
        return sshResults.shift() ?? { code: 0, stdout: '', stderr: '', timedOut: false }
      },
    }),
  }
  return { ctx, calls }
}

function row(context: TestContext, id: string): typeof provisioningJobs.$inferSelect {
  return context.services.db
    .select()
    .from(provisioningJobs)
    .where(eq(provisioningJobs.id, id))
    .get() as typeof provisioningJobs.$inferSelect
}

function addOperationJob(
  context: TestContext,
  machineId: string,
  action: string | null,
  extra: Partial<typeof provisioningJobs.$inferInsert> = {},
): string {
  const id = randomUUID()
  const now = Date.now()
  context.services.db
    .insert(provisioningJobs)
    .values({
      id,
      machineId,
      type: 'operation',
      action,
      params: {},
      status: 'queued',
      steps: steps(),
      host: '10.10.0.10',
      port: 22,
      username: 'deploy',
      credentialRef: 'agent-deploy',
      hostKeyFingerprint: 'SHA256:test',
      createdAt: now,
      updatedAt: now,
      ...extra,
    })
    .run()
  return id
}

function queueRestart(context: TestContext, machineId: string) {
  context.services.operations.addAuthorization({
    machineId,
    kind: 'service',
    target: 'jellyfin.service',
    actor: 'admin',
  })
  return context.services.operations.createOperation({
    machineId,
    actionId: 'service.restart',
    params: { name: 'jellyfin.service' },
    actor: 'admin',
    confirm: 'confirm',
  })
}

describe('management worker policy revalidation', () => {
  test('fails closed before SSH when the host leaves the allowlist', async () => {
    const context = createTestContext({ operatingMode: 'provisioning' })
    try {
      const machine = enrollMachine(context)
      configureManagement(context, machine.machineId)
      const job = queueRestart(context, machine.machineId)
      context.services.config.provisioningAllowedHosts = []
      const { ctx, calls } = workerContext(context)
      await runOperation(ctx, row(context, job.id))
      expect(calls).toEqual([])
      expect(row(context, job.id)).toMatchObject({
        status: 'failed',
        error: 'SSH host is not in PROVISIONING_ALLOWED_HOSTS',
      })
      const audits = context.services.audit.list(20, undefined, 'provisioning.job.failed')
      expect(audits.some((event) => event.targetId === job.id)).toBe(true)
      expect(audits[0]?.actorType).toBe('provisioner')
    } finally {
      context.close()
    }
  })

  test('fails closed when a target authorization is revoked after queueing', async () => {
    const context = createTestContext({ operatingMode: 'provisioning' })
    try {
      const machine = enrollMachine(context)
      configureManagement(context, machine.machineId)
      const job = queueRestart(context, machine.machineId)
      context.services.db
        .delete(machineActionAllowlist)
        .where(eq(machineActionAllowlist.machineId, machine.machineId))
        .run()
      const { ctx, calls } = workerContext(context)
      await runOperation(ctx, row(context, job.id))
      expect(calls).toEqual([])
      expect(row(context, job.id)).toMatchObject({
        status: 'failed',
        error: 'Service authorization was revoked',
      })
    } finally {
      context.close()
    }
  })

  test('fails closed when passwordless sudo is no longer available', async () => {
    const context = createTestContext({ operatingMode: 'provisioning' })
    try {
      const machine = enrollMachine(context)
      configureManagement(context, machine.machineId)
      const id = addOperationJob(context, machine.machineId, 'management.test_sudo')
      context.services.db
        .update(machines)
        .set({ passwordlessSudo: false })
        .where(eq(machines.id, machine.machineId))
        .run()
      const { ctx, calls } = workerContext(context)
      await runOperation(ctx, row(context, id))
      expect(calls).toEqual([])
      expect(row(context, id)).toMatchObject({
        status: 'failed',
        error: 'Passwordless sudo is no longer available for this machine',
      })
    } finally {
      context.close()
    }
  })

  test('rejects restricted or non-SSH actions and executes nothing in demo mode', async () => {
    const context = createTestContext({ operatingMode: 'provisioning' })
    try {
      const machine = enrollMachine(context)
      configureManagement(context, machine.machineId)
      const restricted = addOperationJob(context, machine.machineId, 'agent.refresh_inventory')
      const { ctx, calls } = workerContext(context)
      await runOperation(ctx, row(context, restricted))
      expect(row(context, restricted)).toMatchObject({
        status: 'failed',
        error: 'This action cannot be dispatched through the provisioning worker',
      })

      const management = addOperationJob(context, machine.machineId, 'management.test')
      context.services.config.demoMode = true
      await runOperation(ctx, row(context, management))
      expect(calls).toEqual([])
      expect(row(context, management)).toMatchObject({
        status: 'failed',
        error:
          'This action is disabled in demonstration mode because it could contact real infrastructure.',
      })
    } finally {
      context.close()
    }
  })

  test('audits successful worker completion and revalidates update jobs', async () => {
    const context = createTestContext({ operatingMode: 'provisioning' })
    try {
      const machine = enrollMachine(context)
      configureManagement(context, machine.machineId)
      const op = addOperationJob(context, machine.machineId, 'management.test')
      const { ctx, calls } = workerContext(context, [
        { code: 0, stdout: 'sudo=available\n', stderr: '', timedOut: false },
      ])
      await runOperation(ctx, row(context, op))
      expect(calls.length).toBe(1)
      expect(row(context, op).status).toBe('completed')
      const audits = context.services.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, 'provisioning.job.completed'))
        .all()
      expect(audits.some((event) => event.targetId === op)).toBe(true)

      context.services.db
        .update(machines)
        .set({ managementEnabled: false })
        .where(eq(machines.id, machine.machineId))
        .run()
      const updateId = addOperationJob(context, machine.machineId, null)
      context.services.db
        .update(provisioningJobs)
        .set({ type: 'update', status: 'running', startedAt: Date.now() })
        .where(eq(provisioningJobs.id, updateId))
        .run()
      const updateCtx = workerContext(context)
      await runUpdate(updateCtx.ctx, row(context, updateId))
      expect(updateCtx.calls).toEqual([])
      expect(row(context, updateId).status).toBe('failed')
      expect(row(context, updateId).error).toContain('Remote management was disabled')
    } finally {
      context.close()
    }
  })

  test('cancelling a queued operation releases its maintenance suppression', () => {
    const context = createTestContext({ operatingMode: 'provisioning' })
    try {
      const machine = enrollMachine(context)
      configureManagement(context, machine.machineId)
      const job = queueRestart(context, machine.machineId)
      const suppression = context.services.db
        .select()
        .from(maintenanceSuppressions)
        .where(eq(maintenanceSuppressions.jobId, job.id))
        .get()
      expect(suppression?.releasedAt).toBeNull()
      const cancelled = context.services.provisioning.cancelJob(job.id)
      expect(cancelled.status).toBe('cancelled')
      const released = context.services.db
        .select()
        .from(maintenanceSuppressions)
        .where(eq(maintenanceSuppressions.jobId, job.id))
        .get()
      expect(released?.releasedAt).not.toBeNull()
    } finally {
      context.close()
    }
  })
})
