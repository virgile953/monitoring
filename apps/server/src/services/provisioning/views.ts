import type { provisioningJobs } from '@monitoring/database'
import type { ProvisioningJobDTO } from '@monitoring/protocol'
import type { Step } from '../../modules/provisioning/lifecycle.ts'

export function provisioningJobDto(
  row: typeof provisioningJobs.$inferSelect,
  machineName: string | null,
): ProvisioningJobDTO {
  const steps = (Array.isArray(row.steps) ? row.steps : []) as Step[]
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
    actionName: row.action,
    params: (row.params ?? {}) as Record<string, unknown>,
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
