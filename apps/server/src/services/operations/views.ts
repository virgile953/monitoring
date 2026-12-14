import type { machineActionAllowlist, provisioningJobs, wolTargets } from '@monitoring/database'
import type {
  MachineActionDTO,
  MachineAuthorizationDTO,
  MachineManagementDTO,
  ProvisioningJobDTO,
  WolTargetDTO,
} from '@monitoring/protocol'
import { ACTION_MAP, type ActionDefinition } from '@monitoring/provisioning'
import type { MachineRow } from './policy.ts'

export function managementDto(machine: MachineRow, hostKeyApproved: boolean): MachineManagementDTO {
  return {
    enabled: machine.managementEnabled,
    host: machine.sshHost,
    port: machine.sshPort ?? 22,
    username: machine.sshUsername,
    credentialRef: machine.sshCredentialRef,
    network: machine.managementNetwork,
    hostKeyFingerprint: machine.sshHostKeyFingerprint,
    hostKeyApproved,
    passwordlessSudo: machine.passwordlessSudo,
    lastCheckedAt: machine.sshLastCheckedAt,
    lastSuccessAt: machine.sshLastSuccessAt,
    capabilities: (machine.managementCapabilities ?? {}) as Record<string, boolean | string | null>,
  }
}

export function actionDto(action: ActionDefinition, reason: string | null): MachineActionDTO {
  return {
    id: action.id,
    name: action.name,
    description: action.description,
    group: action.group,
    risk: action.risk,
    executor: action.executor,
    confirmation: action.confirmation,
    available: reason === null,
    reason,
  }
}

export function jobDto(
  row: typeof provisioningJobs.$inferSelect,
  machineName: string | null,
): ProvisioningJobDTO {
  const steps = (Array.isArray(row.steps) ? row.steps : []) as ProvisioningJobDTO['steps']
  return {
    id: row.id,
    machineId: row.machineId,
    machineName,
    type: row.type,
    status: row.status,
    steps,
    host: row.host,
    port: row.port,
    username: row.username,
    credentialRef: row.credentialRef,
    hostKeyFingerprint: row.hostKeyFingerprint,
    releaseId: row.releaseId,
    previousReleaseId: row.previousReleaseId,
    action: row.action,
    actionName: row.action ? (ACTION_MAP.get(row.action)?.name ?? row.action) : null,
    params: Object.fromEntries(
      Object.entries((row.params ?? {}) as Record<string, unknown>).filter(
        ([key]) => !key.startsWith('_'),
      ),
    ),
    rolloutId: row.rolloutId,
    deferredUntil: row.deferredUntil,
    output: row.output,
    error: row.error,
    requestedBy: row.requestedBy,
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    attempt: row.attempt,
    cancelRequested: row.cancelRequested,
  }
}

export function authorizationDto(
  row: typeof machineActionAllowlist.$inferSelect,
): MachineAuthorizationDTO {
  return {
    id: row.id,
    machineId: row.machineId,
    kind: row.kind as 'service' | 'container' | 'backup',
    target: row.target,
    enabled: row.enabled,
    config: (row.config ?? {}) as Record<string, unknown>,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function wolDto(row: typeof wolTargets.$inferSelect): WolTargetDTO {
  return {
    machineId: row.machineId,
    macAddress: row.macAddress,
    broadcastAddress: row.broadcastAddress,
    network: row.network,
    relayMachineId: row.relayMachineId,
    verifyTimeoutSeconds: row.verifyTimeoutSeconds,
    enabled: row.enabled,
    updatedAt: row.updatedAt,
  }
}
