import { randomUUID } from 'node:crypto'
import { readdirSync } from 'node:fs'
import type { AppDatabase } from '@monitoring/database'
import {
  agentReleases,
  machines,
  maintenanceSuppressions,
  provisioningJobs,
} from '@monitoring/database'
import type { ProvisioningJobDTO } from '@monitoring/protocol'
import { DEFAULT_AVAILABILITY, PROTOCOL_VERSION } from '@monitoring/shared'
import { and, desc, eq, inArray, isNull } from 'drizzle-orm'
import type { AppConfig } from '../config.ts'
import type { EventBus } from '../events.ts'
import type { Logger } from '../logger.ts'
import { initialSteps } from '../modules/provisioning/lifecycle.ts'
import { isValidCredentialRef } from '../modules/provisioning/validation.ts'
import type { EnrollmentService } from './enrollment.ts'
import { ProvisioningError } from './provisioning/errors.ts'
import { ProvisioningHostKeys } from './provisioning/host-keys.ts'
import {
  assertProvisioningEnabled,
  isAllowedHost,
  type ProvisioningTarget,
  validateProvisioningTarget,
} from './provisioning/target-policy.ts'
import { provisioningJobDto } from './provisioning/views.ts'

export { ProvisioningError } from './provisioning/errors.ts'
export type { ProvisioningTarget } from './provisioning/target-policy.ts'

export class ProvisioningService {
  private readonly hostKeys: ProvisioningHostKeys

  constructor(
    private readonly db: AppDatabase,
    private readonly config: AppConfig,
    private readonly enrollment: EnrollmentService,
    private readonly bus: EventBus,
    private readonly logger: Logger,
  ) {
    void this.enrollment
    this.hostKeys = new ProvisioningHostKeys(db, config, bus, logger)
  }

  assertEnabled(): void {
    assertProvisioningEnabled(this.config)
  }

  validateTarget(target: ProvisioningTarget): void {
    validateProvisioningTarget(this.config, target)
  }

  listAllowedHosts(): string[] {
    return [...this.config.provisioningAllowedHosts]
  }

  listCredentialRefs(): string[] {
    try {
      return readdirSync(this.config.provisioningKeyDir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && !entry.name.endsWith('.pub'))
        .map((entry) => entry.name)
        .filter((name) => isValidCredentialRef(name))
        .sort()
    } catch {
      return []
    }
  }

  isAllowedHost(host: string): boolean {
    return isAllowedHost(this.config, host)
  }

  scanHost(host: string, port: number) {
    this.assertEnabled()
    return this.hostKeys.scanHost(host, port)
  }

  listHostKeys() {
    return this.hostKeys.listHostKeys()
  }

  approveHostKey(host: string, port: number, keyType: string, actor: string): void {
    this.hostKeys.approveHostKey(host, port, keyType, actor)
  }

  isFingerprintApproved(host: string, port: number, fingerprint: string): boolean {
    return this.hostKeys.isFingerprintApproved(host, port, fingerprint)
  }

  async createInstallJob(
    target: ProvisioningTarget,
    requestedBy: string,
  ): Promise<ProvisioningJobDTO> {
    this.validateTarget(target)
    if (!this.isFingerprintApproved(target.host, target.port, target.hostKeyFingerprint)) {
      throw new ProvisioningError(
        'host_key_not_approved',
        'The SSH host key fingerprint has not been approved',
        422,
      )
    }
    const now = Date.now()
    const machineId = target.machineId ?? randomUUID()
    const existing = this.db.select().from(machines).where(eq(machines.id, machineId)).get()
    const jobId = randomUUID()
    this.db.transaction((tx) => {
      if (!existing) {
        tx.insert(machines)
          .values({
            id: machineId,
            displayName: target.displayName,
            hostname: target.host,
            status: 'pending',
            category: target.category ?? 'cloud-vps',
            availabilityPolicy: target.availabilityPolicy ?? 'always-online',
            provider: target.provider ?? null,
            tags: target.tags ?? [],
            unreachableAfterSeconds: DEFAULT_AVAILABILITY.unreachableAfterSeconds,
            offlineAfterSeconds: DEFAULT_AVAILABILITY.offlineAfterSeconds,
            incidentGraceSeconds: DEFAULT_AVAILABILITY.incidentGraceSeconds,
            notes: target.notes ?? null,
            monitoringEnabled: false,
            enrollmentMethod: 'ssh',
            sshHost: target.host,
            sshPort: target.port,
            sshUsername: target.username,
            sshCredentialRef: target.credentialRef,
            sshHostKeyFingerprint: target.hostKeyFingerprint,
            hostKeyStatus: 'approved',
            createdBy: requestedBy,
            createdAt: now,
            updatedAt: now,
          })
          .run()
      } else {
        tx.update(machines)
          .set({
            sshHost: target.host,
            sshPort: target.port,
            sshUsername: target.username,
            sshCredentialRef: target.credentialRef,
            sshHostKeyFingerprint: target.hostKeyFingerprint,
            hostKeyStatus: 'approved',
            updatedAt: now,
          })
          .where(eq(machines.id, machineId))
          .run()
      }
      tx.insert(provisioningJobs)
        .values({
          id: jobId,
          machineId,
          type: 'install',
          status: 'queued',
          steps: initialSteps(),
          host: target.host,
          port: target.port,
          username: target.username,
          credentialRef: target.credentialRef,
          hostKeyFingerprint: target.hostKeyFingerprint,
          requestedBy,
          createdAt: now,
          updatedAt: now,
        })
        .run()
    })
    this.logger.info('provisioning.job.created', { jobId, machineId, host: target.host })
    this.bus.emit('provisioning.changed', { jobId })
    return this.getJob(jobId)
  }

  async createUpdateJob(
    machineId: string,
    releaseId: string,
    requestedBy: string,
    options: {
      force?: boolean
      action?: 'agent.update' | 'agent.reinstall' | 'agent.rollback'
      previousReleaseId?: string | null
      rolloutId?: string | null
      deferredUntil?: number | null
      idempotencyKey?: string | null
    } = {},
  ): Promise<ProvisioningJobDTO> {
    this.assertEnabled()
    const machine = this.db.select().from(machines).where(eq(machines.id, machineId)).get()
    if (!machine) throw new ProvisioningError('machine_not_found', 'Machine not found', 404)
    let release = this.db.select().from(agentReleases).where(eq(agentReleases.id, releaseId)).get()
    if (!release) throw new ProvisioningError('release_not_found', 'Agent release not found', 404)
    if (options.action === 'agent.rollback') {
      if (!options.previousReleaseId) {
        throw new ProvisioningError(
          'rollback_unavailable',
          'No previous signed agent release is retained for rollback',
          422,
        )
      }
      const previous = this.db
        .select()
        .from(agentReleases)
        .where(eq(agentReleases.id, options.previousReleaseId))
        .get()
      if (!previous) {
        throw new ProvisioningError(
          'rollback_unavailable',
          'The previous agent release artifact is no longer available',
          422,
        )
      }
      release = previous
    }
    if (!machine.managementEnabled) {
      throw new ProvisioningError('management_disabled', 'Remote management is not enabled', 422)
    }
    if (!machine.sshHost || !machine.sshPort || !machine.sshUsername || !machine.sshCredentialRef) {
      throw new ProvisioningError(
        'ssh_not_configured',
        'SSH is not configured for this machine',
        422,
      )
    }
    const normalizedArch =
      machine.architecture === 'aarch64' || machine.architecture === 'arm64'
        ? 'arm64'
        : machine.architecture === 'x86_64' || machine.architecture === 'x64'
          ? 'amd64'
          : machine.architecture
    if (normalizedArch !== release.arch) {
      throw new ProvisioningError(
        'architecture_mismatch',
        `Release is ${release.arch} but the machine is ${machine.architecture ?? 'unknown'}`,
        422,
      )
    }
    if (release.protocolVersion !== PROTOCOL_VERSION) {
      throw new ProvisioningError(
        'protocol_incompatible',
        `Release protocol v${release.protocolVersion} is incompatible with server v${PROTOCOL_VERSION}`,
        422,
      )
    }
    if (
      !options.force &&
      machine.agentVersion === release.version &&
      !options.action?.includes('reinstall') &&
      options.action !== 'agent.rollback'
    ) {
      throw new ProvisioningError('already_current', 'The agent is already on this version', 409)
    }
    const fingerprint = machine.sshHostKeyFingerprint
    if (
      !fingerprint ||
      !this.isFingerprintApproved(machine.sshHost, machine.sshPort, fingerprint)
    ) {
      throw new ProvisioningError(
        'host_key_not_approved',
        'The machine SSH host key is not approved',
        422,
      )
    }
    const active = this.db
      .select({ id: provisioningJobs.id })
      .from(provisioningJobs)
      .where(
        and(
          eq(provisioningJobs.machineId, machineId),
          inArray(provisioningJobs.status, ['queued', 'retrying', 'running']),
        ),
      )
      .get()
    if (active)
      throw new ProvisioningError('job_active', 'A provisioning job is already active', 409)
    if (options.idempotencyKey) {
      const existing = this.db
        .select()
        .from(provisioningJobs)
        .where(eq(provisioningJobs.idempotencyKey, options.idempotencyKey))
        .get()
      if (existing && ['queued', 'retrying', 'running'].includes(existing.status)) {
        return this.toDto(existing)
      }
    }
    const now = Date.now()
    const updateJobId = randomUUID()
    this.db.transaction((tx) => {
      tx.insert(provisioningJobs)
        .values({
          id: updateJobId,
          machineId,
          type: 'update',
          status: 'queued',
          steps: [
            ['connect', 'Test SSH and revalidate management'],
            ['preflight', 'Check architecture, disk space and privileges'],
            ['artifact', 'Verify signed artifact and checksum'],
            ['transfer', 'Transfer and verify artifact on the machine'],
            ['backup', 'Preserve rollback binary'],
            ['install', 'Atomically install agent binary'],
            ['restart', 'Restart agent service'],
            ['verify', 'Verify new session and fresh telemetry'],
            ['rollback', 'Rollback and verify on failure'],
          ].map(([key, label]) => ({ key, label, status: 'pending', detail: null, at: null })),
          host: machine.sshHost,
          port: machine.sshPort,
          username: machine.sshUsername,
          credentialRef: machine.sshCredentialRef,
          hostKeyFingerprint: fingerprint,
          releaseId: release.id,
          previousReleaseId: options.previousReleaseId ?? null,
          action: options.action ?? 'agent.update',
          rolloutId: options.rolloutId ?? null,
          deferredUntil: options.deferredUntil ?? null,
          idempotencyKey: options.idempotencyKey ?? null,
          requestedBy,
          createdAt: now,
          updatedAt: now,
        })
        .run()
      tx.insert(maintenanceSuppressions)
        .values({
          id: randomUUID(),
          machineId,
          jobId: updateJobId,
          reason: options.action ?? 'agent.update',
          until: now + 15 * 60_000,
          createdAt: now,
        })
        .run()
    })
    this.bus.emit('provisioning.changed', { jobId: updateJobId })
    return this.getJob(updateJobId)
  }

  listJobs(limit = 50): ProvisioningJobDTO[] {
    return this.db
      .select()
      .from(provisioningJobs)
      .orderBy(desc(provisioningJobs.createdAt))
      .limit(Math.min(limit, 200))
      .all()
      .map((row) => this.toDto(row))
  }

  getJob(id: string): ProvisioningJobDTO {
    const row = this.db.select().from(provisioningJobs).where(eq(provisioningJobs.id, id)).get()
    if (!row) throw new ProvisioningError('job_not_found', 'Provisioning job not found', 404)
    return this.toDto(row)
  }

  cancelJob(id: string): ProvisioningJobDTO {
    const row = this.db.select().from(provisioningJobs).where(eq(provisioningJobs.id, id)).get()
    if (!row) throw new ProvisioningError('job_not_found', 'Provisioning job not found', 404)
    if (row.status === 'completed' || row.status === 'failed' || row.status === 'cancelled') {
      return this.toDto(row)
    }
    const now = Date.now()
    this.db.transaction((tx) => {
      if (row.status === 'queued') {
        tx.update(provisioningJobs)
          .set({ cancelRequested: true, status: 'cancelled', finishedAt: now, updatedAt: now })
          .where(eq(provisioningJobs.id, id))
          .run()
        tx.update(maintenanceSuppressions)
          .set({ releasedAt: now })
          .where(
            and(eq(maintenanceSuppressions.jobId, id), isNull(maintenanceSuppressions.releasedAt)),
          )
          .run()
      } else {
        tx.update(provisioningJobs)
          .set({ cancelRequested: true, updatedAt: now })
          .where(eq(provisioningJobs.id, id))
          .run()
      }
    })
    this.bus.emit('provisioning.changed', { jobId: id })
    return this.getJob(id)
  }

  toDto(row: typeof provisioningJobs.$inferSelect): ProvisioningJobDTO {
    const machine = row.machineId
      ? this.db
          .select({ displayName: machines.displayName })
          .from(machines)
          .where(eq(machines.id, row.machineId))
          .get()
      : null
    return provisioningJobDto(row, machine?.displayName ?? null)
  }
}

export { ProvisioningWorker } from './provisioning/worker/index.ts'
