import { machineActionAllowlist, machines, wolTargets } from '@monitoring/database'
import { ACTION_MAP } from '@monitoring/provisioning'
import { and, eq } from 'drizzle-orm'
import { ProvisionError } from '../../../modules/provisioning/errors.ts'
import type { Step } from '../../../modules/provisioning/lifecycle.ts'
import { parseCapabilityOutput } from '../../../modules/provisioning/ssh.ts'
import {
  evaluateDemonstrationExecution,
  evaluateManagementEnabled,
} from '../../../security/permissions.ts'
import type { ProvisioningWorkerContext } from './context.ts'
import type { ProvisioningJobRow } from './job-store.ts'

export async function runOperation(
  ctx: ProvisioningWorkerContext,
  row: ProvisioningJobRow,
): Promise<void> {
  const steps = (Array.isArray(row.steps) ? row.steps : []) as Step[]
  try {
    ctx.store.ensureNotCancelled(row)
    const action = row.action ? ACTION_MAP.get(row.action) : null
    if (!action) throw new ProvisionError('unknown_action', 'Unknown operation action')
    const machineId = row.machineId as string
    const management = evaluateManagementEnabled(ctx.config)
    if (!management.allowed) {
      throw new ProvisionError('management_disabled', management.message)
    }
    const demonstration = evaluateDemonstrationExecution(
      ctx.config,
      action.id === 'wol.wake' ? 'wake-on-lan' : 'machine-operation',
    )
    if (!demonstration.allowed) {
      throw new ProvisionError(demonstration.code, demonstration.message)
    }
    if (
      action.executor !== 'ssh' ||
      action.id === 'agent.update' ||
      action.id === 'agent.reinstall' ||
      action.id === 'agent.rollback'
    ) {
      throw new ProvisionError(
        'unsupported_operation',
        'This action cannot be dispatched through the provisioning worker',
      )
    }
    const machine = ctx.db.select().from(machines).where(eq(machines.id, machineId)).get()
    if (!machine) throw new ProvisionError('machine_missing', 'Machine no longer exists')
    if (action.id === 'wol.wake') {
      await runWake(ctx, row, steps)
      return
    }
    if (!machine.managementEnabled) {
      throw new ProvisionError(
        'management_disabled',
        'Remote management was disabled after this job was queued',
      )
    }
    if (
      !machine.sshHost ||
      !machine.sshPort ||
      !machine.sshUsername ||
      !machine.sshCredentialRef ||
      !machine.sshHostKeyFingerprint
    ) {
      throw new ProvisionError('management_changed', 'SSH management configuration changed')
    }
    if (
      row.host !== machine.sshHost ||
      row.port !== machine.sshPort ||
      row.username !== machine.sshUsername ||
      row.credentialRef !== machine.sshCredentialRef ||
      row.hostKeyFingerprint !== machine.sshHostKeyFingerprint
    ) {
      throw new ProvisionError(
        'management_changed',
        'SSH management configuration changed after queueing',
      )
    }
    if (!ctx.service.isAllowedHost(machine.sshHost)) {
      throw new ProvisionError('host_not_allowed', 'SSH host is not in PROVISIONING_ALLOWED_HOSTS')
    }
    if (
      !ctx.service.isFingerprintApproved(
        machine.sshHost,
        machine.sshPort,
        machine.sshHostKeyFingerprint,
      )
    ) {
      throw new ProvisionError('host_key_not_approved', 'SSH host key is no longer approved')
    }
    if (action.requiredCapabilities.includes('sudo') && machine.passwordlessSudo === false) {
      throw new ProvisionError(
        'sudo_unavailable',
        'Passwordless sudo is no longer available for this machine',
      )
    }
    const params = (row.params ?? {}) as Record<string, unknown>
    const target = String(params._target ?? '')
    if (action.id.startsWith('service.')) {
      const allowed = ctx.db
        .select({ id: machineActionAllowlist.id })
        .from(machineActionAllowlist)
        .where(
          and(
            eq(machineActionAllowlist.machineId, machineId),
            eq(machineActionAllowlist.kind, 'service'),
            eq(machineActionAllowlist.target, target),
            eq(machineActionAllowlist.enabled, true),
          ),
        )
        .get()
      if (!allowed) throw new ProvisionError('target_revoked', 'Service authorization was revoked')
    }
    if (action.id.startsWith('container.')) {
      const allowed = ctx.db
        .select({ id: machineActionAllowlist.id })
        .from(machineActionAllowlist)
        .where(
          and(
            eq(machineActionAllowlist.machineId, machineId),
            eq(machineActionAllowlist.kind, 'container'),
            eq(machineActionAllowlist.target, target),
            eq(machineActionAllowlist.enabled, true),
          ),
        )
        .get()
      if (!allowed)
        throw new ProvisionError('target_revoked', 'Container authorization was revoked')
    }
    let backupUnit: string | undefined
    if (action.id === 'backup.run') {
      const backup = ctx.db
        .select()
        .from(machineActionAllowlist)
        .where(
          and(
            eq(machineActionAllowlist.id, String(params.backupId ?? '')),
            eq(machineActionAllowlist.machineId, machineId),
            eq(machineActionAllowlist.kind, 'backup'),
            eq(machineActionAllowlist.enabled, true),
          ),
        )
        .get()
      if (!backup) throw new ProvisionError('target_revoked', 'Backup authorization was revoked')
      backupUnit = backup.target
    }
    const plan = action.buildSteps?.(params, { target, backupUnit }) ?? []
    if (!plan.length) throw new ProvisionError('no_steps', 'Action has no executable steps')
    const ssh = ctx.ssh(ctx.config, row, {
      host: row.host as string,
      port: row.port as number,
      username: row.username as string,
      credentialRef: row.credentialRef as string,
    })
    const outputs: string[] = []
    for (const planned of plan) {
      ctx.store.ensureNotCancelled(row)
      ctx.store.setStep(row.id, steps, planned.key, 'running')
      const result = await ssh.run(planned.command, undefined, planned.timeoutMs)
      if (result.stdout) outputs.push(result.stdout)
      if (result.stderr) outputs.push(result.stderr)
      ctx.store.recordOutput(row.id, outputs.join('\n'))
      const acceptedDisconnect =
        (action.id === 'system.reboot' || action.id === 'system.shutdown') && result.code === 255
      if (result.code !== 0 && !acceptedDisconnect) {
        throw new ProvisionError(
          'command_failed',
          `${action.name} failed with exit code ${result.code}`,
          result.stderr || result.stdout,
        )
      }
      ctx.store.setStep(
        row.id,
        steps,
        planned.key,
        'completed',
        result.code === 255
          ? 'Connection closed after command was accepted'
          : 'Command completed and reported success',
      )
    }
    if (action.id === 'system.reboot') {
      ctx.store.setStep(
        row.id,
        steps,
        plan[plan.length - 1]?.key ?? 'execute',
        'running',
        'Waiting for reboot and new session',
      )
      const beforeBoot = machine.bootId
      let verified = false
      for (let attempt = 0; attempt < 90; attempt += 1) {
        await Bun.sleep(2_000)
        const fresh = ctx.db
          .select({
            bootId: machines.bootId,
            status: machines.status,
            lastHeartbeatAt: machines.lastHeartbeatAt,
          })
          .from(machines)
          .where(eq(machines.id, machineId))
          .get()
        if (
          fresh?.bootId &&
          fresh.bootId !== beforeBoot &&
          fresh.status === 'online' &&
          (fresh.lastHeartbeatAt ?? 0) > (row.startedAt ?? 0)
        ) {
          verified = true
          break
        }
      }
      if (!verified) {
        throw new ProvisionError(
          'reboot_inconclusive',
          'Reboot command was accepted but a changed boot ID and new authenticated session were not verified',
        )
      }
      ctx.store.setStep(
        row.id,
        steps,
        plan[plan.length - 1]?.key ?? 'execute',
        'completed',
        'New boot ID and authenticated session verified',
      )
    }
    if (action.id === 'system.shutdown') {
      const planned = plan[plan.length - 1]?.key ?? 'execute'
      ctx.store.setStep(
        row.id,
        steps,
        planned,
        'running',
        'Waiting for the agent connection to stop',
      )
      for (let attempt = 0; attempt < 20; attempt += 1) {
        await Bun.sleep(2_000)
        const fresh = ctx.db
          .select({ status: machines.status, lastHeartbeatAt: machines.lastHeartbeatAt })
          .from(machines)
          .where(eq(machines.id, machineId))
          .get()
        if (!fresh || fresh.status === 'offline' || fresh.status === 'unreachable') break
      }
      ctx.store.setStep(
        row.id,
        steps,
        planned,
        'completed',
        'Shutdown accepted; the machine lost connectivity. Physical power state cannot be confirmed.',
      )
    }
    if (action.id.startsWith('management.')) {
      const parsed = parseCapabilityOutput(outputs.join('\n'))
      ctx.db
        .update(machines)
        .set({
          managementCapabilities: parsed,
          passwordlessSudo:
            parsed.sudo === 'available'
              ? true
              : parsed.sudo === 'unavailable'
                ? false
                : machine.passwordlessSudo,
          sshLastCheckedAt: Date.now(),
          sshLastSuccessAt: Date.now(),
          updatedAt: Date.now(),
        })
        .where(eq(machines.id, machineId))
        .run()
    }
    if (action.id === 'backup.run') {
      const planned = plan[plan.length - 1]?.key ?? 'execute'
      ctx.store.setStep(
        row.id,
        steps,
        planned,
        'completed',
        'Backup unit executed; restorability is not verified by this action',
      )
    }
    ctx.store.succeed(row.id, steps)
  } catch (error) {
    const message = error instanceof ProvisionError ? error.message : (error as Error).message
    ctx.store.fail(
      row.id,
      steps,
      message,
      error instanceof ProvisionError ? error.detail : undefined,
    )
  }
}

async function runWake(
  ctx: ProvisioningWorkerContext,
  row: ProvisioningJobRow,
  steps: Step[],
): Promise<void> {
  const machineId = row.machineId as string
  const wol = ctx.db.select().from(wolTargets).where(eq(wolTargets.machineId, machineId)).get()
  if (!wol?.enabled) throw new ProvisionError('wol_not_configured', 'Wake-on-LAN is not configured')
  const relayId = wol.relayMachineId
  if (!relayId) throw new ProvisionError('wol_relay_missing', 'No Wake-on-LAN relay is configured')
  const relay = ctx.db.select().from(machines).where(eq(machines.id, relayId)).get()
  if (
    !relay?.managementEnabled ||
    !relay.sshHost ||
    !relay.sshPort ||
    !relay.sshUsername ||
    !relay.sshCredentialRef ||
    !relay.sshHostKeyFingerprint
  ) {
    throw new ProvisionError('wol_relay_unavailable', 'Wake relay is not remotely manageable')
  }
  if (!ctx.service.isAllowedHost(relay.sshHost)) {
    throw new ProvisionError('host_not_allowed', 'SSH host is not in PROVISIONING_ALLOWED_HOSTS')
  }
  if (
    !ctx.service.isFingerprintApproved(relay.sshHost, relay.sshPort, relay.sshHostKeyFingerprint)
  ) {
    throw new ProvisionError('wol_relay_untrusted', 'Wake relay SSH host key is not approved')
  }
  if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(wol.macAddress)) {
    throw new ProvisionError('wol_invalid_mac', 'Wake MAC address is invalid')
  }
  if (!/^[0-9a-f.:]+$/i.test(wol.broadcastAddress)) {
    throw new ProvisionError('wol_invalid_broadcast', 'Wake broadcast address is invalid')
  }
  const relayRow = {
    ...row,
    host: relay.sshHost,
    port: relay.sshPort,
    username: relay.sshUsername,
    credentialRef: relay.sshCredentialRef,
    hostKeyFingerprint: relay.sshHostKeyFingerprint,
  }
  const ssh = ctx.ssh(ctx.config, relayRow, {
    host: relay.sshHost,
    port: relay.sshPort,
    username: relay.sshUsername,
    credentialRef: relay.sshCredentialRef,
  })
  const macHex = wol.macAddress.replaceAll(':', '').toLowerCase()
  const packet = 'ff'.repeat(6) + macHex.repeat(16)
  ctx.store.setStep(row.id, steps, 'queued', 'running')
  const command = `python3 -c "import socket; s=socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1); s.sendto(bytes.fromhex('${packet}'), ('${wol.broadcastAddress}', 9))"`
  const result = await ssh.run(command, undefined, 30_000)
  if (result.code !== 0) {
    throw new ProvisionError(
      'wol_send_failed',
      'Unable to send the Wake-on-LAN packet',
      result.stderr,
    )
  }
  ctx.store.recordOutput(row.id, 'Magic packet transmitted by the approved relay')
  ctx.store.setStep(
    row.id,
    steps,
    'queued',
    'running',
    'Packet sent; waiting for the agent to reconnect',
  )
  let verified = false
  const deadline = Date.now() + Math.min(900, Math.max(30, wol.verifyTimeoutSeconds)) * 1000
  while (Date.now() < deadline) {
    await Bun.sleep(3_000)
    const fresh = ctx.db
      .select({ status: machines.status, lastHeartbeatAt: machines.lastHeartbeatAt })
      .from(machines)
      .where(eq(machines.id, machineId))
      .get()
    if (fresh?.status === 'online' && (fresh.lastHeartbeatAt ?? 0) > (row.startedAt ?? 0)) {
      verified = true
      break
    }
  }
  if (!verified) {
    throw new ProvisionError(
      'wol_not_confirmed',
      'The magic packet was sent but the machine did not reconnect within the verification window',
    )
  }
  ctx.store.setStep(row.id, steps, 'queued', 'completed', 'Packet sent and the agent reconnected')
  ctx.store.succeed(row.id, steps)
}
