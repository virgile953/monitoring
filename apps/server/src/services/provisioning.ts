import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { AppDatabase } from '@monitoring/database'
import {
  agentReleases,
  agentSessions,
  machineActionAllowlist,
  machines,
  maintenanceSuppressions,
  provisioningJobs,
  rollouts,
  sshHostKeys,
  telemetrySnapshots,
  wolTargets,
} from '@monitoring/database'
import type { ProvisioningJobDTO } from '@monitoring/protocol'
import { ACTION_MAP, AGENT_COMMAND_ACTIONS } from '@monitoring/provisioning'
import { DEFAULT_AVAILABILITY, PROTOCOL_VERSION } from '@monitoring/shared'
import { and, desc, eq, gte, inArray, isNull, sql } from 'drizzle-orm'
import type { AppConfig } from '../config.ts'
import { changesOf } from '../db-utils.ts'
import type { EventBus } from '../events.ts'
import type { Logger } from '../logger.ts'
import type { EnrollmentService } from './enrollment.ts'

const JOB_STEPS = [
  ['connect', 'Test SSH connectivity'],
  ['host-key', 'Verify SSH host key'],
  ['detect', 'Detect distribution and architecture'],
  ['systemd', 'Check systemd availability'],
  ['privileges', 'Verify installation privileges'],
  ['artifact', 'Verify agent artifact'],
  ['identity', 'Create monitoring system user'],
  ['install', 'Install agent executable'],
  ['configure', 'Write protected configuration'],
  ['service', 'Install and start systemd service'],
  ['enroll', 'Wait for authenticated enrollment'],
  ['telemetry', 'Verify first telemetry snapshot'],
] as const

type Step = {
  key: string
  label: string
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped'
  detail: string | null
  at: number | null
}

export interface ProvisioningTarget {
  displayName: string
  host: string
  port: number
  username: string
  credentialRef: string
  hostKeyFingerprint: string
  provider?: string | null
  category?: string
  availabilityPolicy?: string
  tags?: string[]
  notes?: string | null
  machineId?: string
}

export class ProvisioningError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 422 | 503 = 400,
  ) {
    super(message)
    this.name = 'ProvisioningError'
  }
}

interface SshResult {
  code: number
  stdout: string
  stderr: string
  timedOut: boolean
}

export class ProvisioningService {
  constructor(
    private readonly db: AppDatabase,
    private readonly config: AppConfig,
    private readonly enrollment: EnrollmentService,
    private readonly bus: EventBus,
    private readonly logger: Logger,
  ) {
    void this.enrollment
  }

  assertEnabled(): void {
    if (!this.config.provisioningEnabled) {
      throw new ProvisioningError(
        'provisioning_disabled',
        'SSH provisioning is disabled on this server',
        403,
      )
    }
  }

  validateTarget(target: ProvisioningTarget): void {
    this.assertEnabled()
    if (!isValidHost(target.host)) throw new ProvisioningError('invalid_host', 'Invalid SSH host')
    if (!this.isAllowedHost(target.host)) {
      throw new ProvisioningError(
        'host_not_allowed',
        'SSH host is not in PROVISIONING_ALLOWED_HOSTS',
        403,
      )
    }
    if (!Number.isInteger(target.port) || target.port < 1 || target.port > 65535) {
      throw new ProvisioningError('invalid_port', 'Invalid SSH port')
    }
    if (!/^[a-z_][a-z0-9_-]{0,31}$/i.test(target.username)) {
      throw new ProvisioningError('invalid_username', 'Invalid SSH username')
    }
    if (!isValidCredentialRef(target.credentialRef)) {
      throw new ProvisioningError('invalid_credential', 'Invalid SSH credential reference')
    }
    if (!/^SHA256:[A-Za-z0-9+/]{43}=?$/.test(target.hostKeyFingerprint)) {
      throw new ProvisioningError('invalid_fingerprint', 'Invalid SSH host key fingerprint')
    }
    const keyPath = path.join(this.config.provisioningKeyDir, target.credentialRef)
    if (!existsSync(keyPath) || !statSync(keyPath).isFile()) {
      throw new ProvisioningError(
        'credential_missing',
        'The referenced SSH key is not present in the provisioning key directory',
        422,
      )
    }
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
    const allowed = this.config.provisioningAllowedHosts
    if (allowed.length === 0) return false
    const normalized = host.toLowerCase()
    return allowed.some((entry) => {
      const candidate = entry.trim().toLowerCase()
      if (!candidate) return false
      if (candidate.startsWith('*.')) return normalized.endsWith(candidate.slice(1))
      return normalized === candidate
    })
  }

  async scanHost(
    host: string,
    port: number,
  ): Promise<Array<{ keyType: string; fingerprint: string; publicKey: string }>> {
    this.assertEnabled()
    if (!isValidHost(host)) throw new ProvisioningError('invalid_host', 'Invalid SSH host')
    if (!this.isAllowedHost(host)) {
      throw new ProvisioningError(
        'host_not_allowed',
        'SSH host is not in PROVISIONING_ALLOWED_HOSTS',
        403,
      )
    }
    const result = await runCommand(['ssh-keyscan', '-T', '8', '-p', String(port), host], 15_000)
    if (result.code !== 0 || !result.stdout.trim()) {
      throw new ProvisioningError('scan_failed', 'Unable to retrieve the SSH host key', 422)
    }
    const keys: Array<{ keyType: string; fingerprint: string; publicKey: string }> = []
    for (const line of result.stdout.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const parts = trimmed.split(/\s+/)
      if (parts.length < 3) continue
      const keyType = parts[1] ?? ''
      const publicKey = parts[2] ?? ''
      if (!keyType || !publicKey) continue
      const fingerprint = fingerprintOf(publicKey)
      keys.push({ keyType, fingerprint, publicKey })
      this.db
        .insert(sshHostKeys)
        .values({
          host,
          port,
          keyType,
          fingerprint,
          publicKey,
          status: 'pending',
          firstSeenAt: Date.now(),
        })
        .onConflictDoUpdate({
          target: [sshHostKeys.host, sshHostKeys.port, sshHostKeys.keyType],
          set: { fingerprint, publicKey },
        })
        .run()
    }
    return keys
  }

  listHostKeys() {
    return this.db.select().from(sshHostKeys).orderBy(desc(sshHostKeys.firstSeenAt)).all()
  }

  approveHostKey(host: string, port: number, keyType: string, actor: string): void {
    const result = this.db
      .update(sshHostKeys)
      .set({ status: 'approved', approvedAt: Date.now(), approvedBy: actor })
      .where(
        and(
          eq(sshHostKeys.host, host),
          eq(sshHostKeys.port, port),
          eq(sshHostKeys.keyType, keyType),
        ),
      )
      .run()
    if (changesOf(result) === 0) throw new ProvisioningError('not_found', 'Host key not found', 404)
    const approved = this.db
      .select()
      .from(sshHostKeys)
      .where(
        and(
          eq(sshHostKeys.host, host),
          eq(sshHostKeys.port, port),
          eq(sshHostKeys.keyType, keyType),
        ),
      )
      .get()
    if (approved) {
      const now = Date.now()
      const linked = this.db
        .select({ id: machines.id })
        .from(machines)
        .where(and(eq(machines.sshHost, host), eq(machines.sshPort, port)))
        .all()
      if (linked.length > 0) {
        this.db
          .update(machines)
          .set({
            sshHostKeyFingerprint: approved.fingerprint,
            hostKeyStatus: 'approved',
            updatedAt: now,
          })
          .where(and(eq(machines.sshHost, host), eq(machines.sshPort, port)))
          .run()
        for (const machine of linked) this.bus.emit('machine.changed', { machineId: machine.id })
      }
    }
    this.logger.info('provisioning.host_key.approved', { host, port, keyType, actor })
  }

  isFingerprintApproved(host: string, port: number, fingerprint: string): boolean {
    const row = this.db
      .select()
      .from(sshHostKeys)
      .where(
        and(
          eq(sshHostKeys.host, host),
          eq(sshHostKeys.port, port),
          eq(sshHostKeys.fingerprint, fingerprint),
          eq(sshHostKeys.status, 'approved'),
        ),
      )
      .get()
    return Boolean(row)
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
    this.db
      .update(provisioningJobs)
      .set({
        cancelRequested: true,
        ...(row.status === 'queued' ? { status: 'cancelled', finishedAt: Date.now() } : {}),
        updatedAt: Date.now(),
      })
      .where(eq(provisioningJobs.id, id))
      .run()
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
    const steps = (Array.isArray(row.steps) ? row.steps : []) as Step[]
    return {
      id: row.id,
      machineId: row.machineId,
      machineName: machine?.displayName ?? null,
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
}

export class ProvisioningWorker {
  private timer: ReturnType<typeof setInterval> | null = null
  private busy = false

  constructor(
    private readonly db: AppDatabase,
    private readonly config: AppConfig,
    private readonly enrollment: EnrollmentService,
    private readonly service: ProvisioningService,
    private readonly bus: EventBus,
    private readonly logger: Logger,
  ) {
    void this.enrollment
  }

  start(): void {
    this.recoverInterrupted()
    this.timer = setInterval(() => void this.tick(), 5_000)
    this.logger.info('provisioning.worker.started')
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  recoverInterrupted(): void {
    const now = Date.now()
    const rows = this.db
      .select()
      .from(provisioningJobs)
      .where(eq(provisioningJobs.status, 'running'))
      .all()
    for (const row of rows) {
      if (!row.leaseUntil || row.leaseUntil < now) {
        this.db
          .update(provisioningJobs)
          .set({
            status: row.cancelRequested ? 'cancelled' : 'retrying',
            leaseUntil: null,
            updatedAt: now,
          })
          .where(eq(provisioningJobs.id, row.id))
          .run()
        this.logger.warn('provisioning.job.recovered', { jobId: row.id })
      }
    }
  }

  private async tick(): Promise<void> {
    const now = Date.now()
    if (this.busy || !this.config.provisioningEnabled) return
    this.busy = true
    try {
      const candidates = this.db
        .select()
        .from(provisioningJobs)
        .where(inArray(provisioningJobs.status, ['queued', 'retrying']))
        .orderBy(provisioningJobs.createdAt)
        .limit(20)
        .all()
      const job = candidates.find(
        (candidate) =>
          (!candidate.deferredUntil || candidate.deferredUntil <= now) &&
          !(
            candidate.type === 'operation' &&
            candidate.action &&
            AGENT_COMMAND_ACTIONS.has(candidate.action)
          ),
      )
      if (!job) return
      const leased = this.db
        .update(provisioningJobs)
        .set({
          status: 'running',
          startedAt: job.startedAt ?? now,
          leaseUntil: now + 10 * 60_000,
          attempt: job.attempt + 1,
          updatedAt: now,
        })
        .where(
          and(
            eq(provisioningJobs.id, job.id),
            inArray(provisioningJobs.status, ['queued', 'retrying']),
          ),
        )
        .run()
      if (changesOf(leased) === 0) return
      const fresh = this.db
        .select()
        .from(provisioningJobs)
        .where(eq(provisioningJobs.id, job.id))
        .get()
      if (!fresh) return
      if (fresh.type === 'install') await this.runInstall(fresh)
      else if (fresh.type === 'update') await this.runUpdate(fresh)
      else if (fresh.type === 'operation') await this.runOperation(fresh)
      else this.fail(fresh.id, null, 'Unsupported job type')
    } catch (error) {
      this.logger.error('provisioning.worker.tick_failed', {
        error: error instanceof Error ? error.message : String(error),
      })
    } finally {
      this.busy = false
    }
  }

  private async runInstall(row: typeof provisioningJobs.$inferSelect): Promise<void> {
    const steps = (Array.isArray(row.steps) ? row.steps : []) as Step[]
    try {
      this.ensureNotCancelled(row)
      const host = row.host as string
      const port = row.port as number
      const username = row.username as string
      const credentialRef = row.credentialRef as string
      const machineId = row.machineId as string

      this.setStep(row.id, steps, 'connect', 'running')
      const ssh = this.ssh(row, host, port, username, credentialRef)
      const connect = await ssh.run('true')
      if (connect.code !== 0)
        throw new ProvisionError('ssh_failed', 'SSH connection failed', connect.stderr)
      this.setStep(row.id, steps, 'connect', 'completed', 'Connection established')

      this.setStep(row.id, steps, 'host-key', 'running')
      const scan = await this.service.scanHost(host, port)
      const expected = row.hostKeyFingerprint
      const match = scan.find((key) => key.fingerprint === expected)
      if (!match)
        throw new ProvisionError(
          'host_key_mismatch',
          'SSH host key does not match the approved fingerprint',
        )
      this.setStep(row.id, steps, 'host-key', 'completed', 'Fingerprint verified')

      this.setStep(row.id, steps, 'detect', 'running')
      const osRelease = await ssh.run('cat /etc/os-release')
      if (osRelease.code !== 0)
        throw new ProvisionError('detect_failed', 'Unable to read /etc/os-release')
      const uname = await ssh.run('uname -m')
      const archRaw = uname.stdout.trim()
      const arch =
        archRaw === 'x86_64' || archRaw === 'amd64'
          ? 'amd64'
          : archRaw === 'aarch64' || archRaw === 'arm64'
            ? 'arm64'
            : null
      if (!arch)
        throw new ProvisionError(
          'unsupported_arch',
          `Unsupported architecture: ${archRaw || 'unknown'}`,
        )
      const distro = /^ID=([a-z]+)/m.exec(osRelease.stdout)?.[1] ?? 'unknown'
      if (!['ubuntu', 'debian'].includes(distro)) {
        throw new ProvisionError('unsupported_distro', `Unsupported distribution: ${distro}`)
      }
      this.setStep(row.id, steps, 'detect', 'completed', `${distro} ${arch}`)

      this.setStep(row.id, steps, 'systemd', 'running')
      const systemd = await ssh.run('systemctl --version')
      if (systemd.code !== 0)
        throw new ProvisionError('systemd_missing', 'systemd is not available')
      this.setStep(row.id, steps, 'systemd', 'completed')

      this.setStep(row.id, steps, 'privileges', 'running')
      const sudo = username === 'root' ? await ssh.run('true') : await ssh.run('sudo -n true')
      if (sudo.code !== 0) {
        throw new ProvisionError('no_privileges', 'Passwordless sudo or root access is required')
      }
      this.setStep(row.id, steps, 'privileges', 'completed')

      this.setStep(row.id, steps, 'artifact', 'running')
      const release = this.db
        .select()
        .from(agentReleases)
        .where(eq(agentReleases.arch, arch))
        .orderBy(desc(agentReleases.buildTimestamp))
        .limit(1)
        .get()
      if (!release)
        throw new ProvisionError('artifact_missing', `No agent release is available for ${arch}`)
      const artifact = readFileSync(release.artifactPath)
      const checksum = createHash('sha256').update(artifact).digest('hex')
      if (checksum !== release.checksum) {
        throw new ProvisionError(
          'artifact_invalid',
          'Agent artifact checksum does not match the release manifest',
        )
      }
      this.db
        .update(provisioningJobs)
        .set({ releaseId: release.id })
        .where(eq(provisioningJobs.id, row.id))
        .run()
      this.setStep(row.id, steps, 'artifact', 'completed', `${release.version} ${arch}`)

      this.setStep(row.id, steps, 'identity', 'running')
      const sudoPrefix = username === 'root' ? '' : 'sudo -n '
      const user = await ssh.run(
        `${sudoPrefix}sh -c 'id -u monitoring-agent >/dev/null 2>&1 || useradd --system --home-dir /var/lib/monitoring-agent --create-home --shell /usr/sbin/nologin monitoring-agent'`,
      )
      if (user.code !== 0)
        throw new ProvisionError('user_failed', 'Unable to create monitoring user', user.stderr)
      const dir = await ssh.run(
        `${sudoPrefix}install -d -o monitoring-agent -g monitoring-agent -m 0750 /var/lib/monitoring-agent && ${sudoPrefix}install -d -o monitoring-agent -g monitoring-agent -m 0700 /etc/monitoring-agent`,
      )
      if (dir.code !== 0)
        throw new ProvisionError(
          'directory_failed',
          'Unable to create agent directories',
          dir.stderr,
        )
      this.setStep(row.id, steps, 'identity', 'completed')

      this.setStep(row.id, steps, 'install', 'running')
      const token = this.enrollment.createToken({
        label: `ssh provisioning ${row.id}`,
        ttlSeconds: 3600,
        autoApprove: true,
        machineId,
        kind: 'enroll',
        createdBy: row.requestedBy,
      })
      const temporary = `/tmp/monitoring-agent-${row.id}`
      const upload = await ssh.run(`cat > ${temporary}`, artifact, 120_000)
      if (upload.code !== 0)
        throw new ProvisionError('upload_failed', 'Unable to upload agent artifact', upload.stderr)
      const install = await ssh.run(
        `${sudoPrefix}install -m 0755 -o root -g root ${temporary} /usr/local/bin/monitoring-agent && rm -f ${temporary}`,
      )
      if (install.code !== 0)
        throw new ProvisionError('install_failed', 'Unable to install agent binary', install.stderr)
      this.setStep(row.id, steps, 'install', 'completed')

      this.setStep(row.id, steps, 'configure', 'running')
      const agentConfig = JSON.stringify(
        {
          serverUrl: this.config.agentPublicUrl,
          machineId,
          enrollmentToken: token.token,
          dataDir: '/var/lib/monitoring-agent',
          dockerEnabled: false,
          updatesEnabled: true,
        },
        null,
        2,
      )
      const writeConfig = await ssh.run(
        `${sudoPrefix}tee /etc/monitoring-agent/agent.json >/dev/null && ${sudoPrefix}chown monitoring-agent:monitoring-agent /etc/monitoring-agent/agent.json && ${sudoPrefix}chmod 0600 /etc/monitoring-agent/agent.json`,
        Buffer.from(agentConfig),
      )
      if (writeConfig.code !== 0)
        throw new ProvisionError('config_failed', 'Unable to write agent configuration')
      this.setStep(row.id, steps, 'configure', 'completed')

      this.setStep(row.id, steps, 'service', 'running')
      const unit = systemdUnit()
      const writeUnit = await ssh.run(
        `${sudoPrefix}tee /etc/systemd/system/monitoring-agent.service >/dev/null`,
        Buffer.from(unit),
      )
      if (writeUnit.code !== 0)
        throw new ProvisionError('unit_failed', 'Unable to write systemd unit')
      const enable = await ssh.run(
        `${sudoPrefix}systemctl daemon-reload && ${sudoPrefix}systemctl enable --now monitoring-agent.service`,
      )
      if (enable.code !== 0)
        throw new ProvisionError('start_failed', 'Unable to start agent service', enable.stderr)
      this.setStep(row.id, steps, 'service', 'completed')

      this.setStep(row.id, steps, 'enroll', 'running')
      const enrolledAt = Date.now()
      let credentialSeen = false
      for (let attempt = 0; attempt < 45; attempt += 1) {
        this.ensureNotCancelled(row)
        const used = this.db
          .select({ id: telemetrySnapshots.id })
          .from(telemetrySnapshots)
          .where(
            and(
              eq(telemetrySnapshots.machineId, machineId),
              sql`${telemetrySnapshots.receivedAt} >= ${enrolledAt}`,
            ),
          )
          .get()
        if (used) {
          credentialSeen = true
          break
        }
        await Bun.sleep(2_000)
      }
      if (!credentialSeen) {
        throw new ProvisionError(
          'enrollment_timeout',
          'The agent did not enroll and send telemetry',
        )
      }
      this.setStep(row.id, steps, 'enroll', 'completed')

      this.setStep(row.id, steps, 'telemetry', 'completed', 'First snapshot received')
      this.db
        .update(machines)
        .set({ monitoringEnabled: true, updatedAt: Date.now() })
        .where(eq(machines.id, machineId))
        .run()
      this.succeed(row.id, steps)
    } catch (error) {
      const provision = error instanceof ProvisionError ? error : null
      const message = provision?.message ?? (error as Error).message
      this.fail(row.id, steps, message, provision?.detail)
    }
  }

  private async runUpdate(row: typeof provisioningJobs.$inferSelect): Promise<void> {
    const steps = (Array.isArray(row.steps) ? row.steps : []) as Step[]
    let modified = false
    let rollbackAttempted = false
    let rollbackVerified = false
    let previousVersion: string | null = null
    try {
      this.ensureNotCancelled(row)
      const host = row.host as string
      const port = row.port as number
      const username = row.username as string
      const credentialRef = row.credentialRef as string
      const machineId = row.machineId as string
      const ssh = this.ssh(row, host, port, username, credentialRef)
      const sudoPrefix = username === 'root' ? '' : 'sudo -n '
      previousVersion =
        this.db
          .select({ agentVersion: machines.agentVersion })
          .from(machines)
          .where(eq(machines.id, machineId))
          .get()?.agentVersion ?? null

      this.setStep(row.id, steps, 'connect', 'running')
      const connect = await ssh.run('true')
      if (connect.code !== 0) throw new ProvisionError('ssh_failed', 'SSH connection failed')
      this.setStep(row.id, steps, 'connect', 'completed')

      this.setStep(row.id, steps, 'preflight', 'running')
      const release = row.releaseId
        ? this.db.select().from(agentReleases).where(eq(agentReleases.id, row.releaseId)).get()
        : null
      if (!release) throw new ProvisionError('release_missing', 'Agent release not found')
      const remoteArch = await ssh.run('uname -m')
      const architecture =
        remoteArch.stdout.trim() === 'aarch64'
          ? 'arm64'
          : remoteArch.stdout.trim() === 'x86_64'
            ? 'amd64'
            : ''
      if (architecture !== release.arch) {
        throw new ProvisionError(
          'architecture_mismatch',
          `Machine reports ${remoteArch.stdout.trim() || 'unknown'} but the release is ${release.arch}`,
        )
      }
      const systemd = await ssh.run('systemctl --version >/dev/null 2>&1')
      if (systemd.code !== 0) throw new ProvisionError('systemd_missing', 'systemd is unavailable')
      if (username !== 'root') {
        const sudo = await ssh.run('sudo -n true')
        if (sudo.code !== 0)
          throw new ProvisionError('sudo_unavailable', 'Passwordless sudo is unavailable')
      }
      const disk = await ssh.run('df -Pk /usr/local/bin | tail -1')
      const availableKb = Number.parseInt(disk.stdout.trim().split(/\s+/)[3] ?? '0', 10)
      if (
        !Number.isFinite(availableKb) ||
        availableKb * 1024 < release.sizeBytes * 2 + 10_000_000
      ) {
        throw new ProvisionError('disk_space', 'Insufficient disk space for the agent update')
      }
      const installed = await ssh.run('test -x /usr/local/bin/monitoring-agent')
      if (installed.code !== 0)
        throw new ProvisionError('agent_missing', 'Agent binary is not installed')
      this.setStep(row.id, steps, 'preflight', 'completed')

      this.setStep(row.id, steps, 'artifact', 'running')
      const artifact = readFileSync(release.artifactPath)
      const checksum = createHash('sha256').update(artifact).digest('hex')
      if (checksum !== release.checksum) {
        throw new ProvisionError(
          'artifact_invalid',
          'Agent artifact checksum does not match the release manifest',
        )
      }
      this.setStep(row.id, steps, 'artifact', 'completed')

      this.setStep(row.id, steps, 'transfer', 'running')
      const temporary = `/tmp/monitoring-agent-update-${row.id}`
      const upload = await ssh.run(`cat > ${temporary}`, artifact, 120_000)
      if (upload.code !== 0)
        throw new ProvisionError('upload_failed', 'Unable to upload agent artifact')
      const remoteChecksum = await ssh.run(`sha256sum ${temporary}`)
      if (remoteChecksum.code !== 0 || !remoteChecksum.stdout.startsWith(checksum)) {
        await ssh.run(`rm -f ${temporary}`)
        throw new ProvisionError('transfer_invalid', 'Transferred artifact checksum did not match')
      }
      this.setStep(row.id, steps, 'transfer', 'completed')

      this.setStep(row.id, steps, 'backup', 'running')
      const backup = await ssh.run(
        `${sudoPrefix}cp -p /usr/local/bin/monitoring-agent /usr/local/bin/monitoring-agent.previous`,
      )
      if (backup.code !== 0)
        throw new ProvisionError('backup_failed', 'Unable to preserve the current agent binary')
      this.setStep(row.id, steps, 'backup', 'completed')

      this.setStep(row.id, steps, 'install', 'running')
      const install = await ssh.run(
        `${sudoPrefix}chmod 0755 ${temporary} && ${sudoPrefix}mv ${temporary} /usr/local/bin/.monitoring-agent.new && ${sudoPrefix}mv /usr/local/bin/.monitoring-agent.new /usr/local/bin/monitoring-agent`,
      )
      if (install.code !== 0)
        throw new ProvisionError('install_failed', 'Unable to install new agent binary')
      modified = true
      this.setStep(row.id, steps, 'install', 'completed')

      this.setStep(row.id, steps, 'restart', 'running')
      // Capture the cutoff before the service starts so a fast agent cannot
      // establish its new session between the restart and this timestamp.
      const restartedAt = Date.now()
      const restart = await ssh.run(`${sudoPrefix}systemctl restart monitoring-agent.service`)
      if (restart.code !== 0)
        throw new ProvisionError('restart_failed', 'Unable to restart agent service')
      const healthy = await ssh.run(`${sudoPrefix}systemctl is-active monitoring-agent.service`)
      if (healthy.stdout.trim() !== 'active') {
        throw new ProvisionError('service_unhealthy', 'monitoring-agent.service is not active')
      }
      this.setStep(row.id, steps, 'restart', 'completed')

      this.setStep(row.id, steps, 'verify', 'running')
      const verified = await this.verifyAgentSession(machineId, release.version, restartedAt)
      if (!verified) {
        throw new ProvisionError(
          'verify_failed',
          'Updated agent did not establish a new authenticated session with fresh telemetry',
        )
      }
      this.db
        .update(machines)
        .set({
          agentPreviousVersion: previousVersion,
          agentUpdateAvailable: false,
          updatedAt: Date.now(),
        })
        .where(eq(machines.id, machineId))
        .run()
      this.setStep(row.id, steps, 'verify', 'completed', `Agent ${release.version} reconnected`)
      this.succeed(row.id, steps)
    } catch (error) {
      const message = error instanceof ProvisionError ? error.message : (error as Error).message
      if (modified) {
        rollbackAttempted = true
        this.setStep(row.id, steps, 'rollback', 'running')
        try {
          const host = row.host as string
          const port = row.port as number
          const username = row.username as string
          const credentialRef = row.credentialRef as string
          const machineId = row.machineId as string
          const ssh = this.ssh(row, host, port, username, credentialRef)
          const sudoPrefix = username === 'root' ? '' : 'sudo -n '
          // Same cutoff rule as the forward path: the rollback session must
          // begin after this point, not during the SSH round trip.
          const rollbackAt = Date.now()
          const restore = await ssh.run(
            `${sudoPrefix}mv /usr/local/bin/monitoring-agent.previous /usr/local/bin/monitoring-agent && ${sudoPrefix}systemctl restart monitoring-agent.service`,
            undefined,
            90_000,
          )
          if (restore.code === 0 && previousVersion) {
            rollbackVerified = await this.verifyAgentSession(machineId, previousVersion, rollbackAt)
          }
          if (rollbackVerified) {
            this.setStep(
              row.id,
              steps,
              'rollback',
              'completed',
              `Restored agent ${previousVersion}`,
            )
            this.db
              .update(machines)
              .set({ agentPreviousVersion: null, updatedAt: Date.now() })
              .where(eq(machines.id, machineId))
              .run()
            this.fail(
              row.id,
              steps,
              `Update failed and rollback succeeded: ${message}`,
              'The previous verified agent reconnected and sent fresh telemetry.',
            )
            return
          }
        } catch (rollbackError) {
          this.logger.error('provisioning.rollback.failed', {
            jobId: row.id,
            error: rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
          })
        }
        this.setStep(
          row.id,
          steps,
          'rollback',
          'failed',
          'Previous agent did not establish a verified session',
        )
        this.fail(
          row.id,
          steps,
          `Update failed and rollback could not be verified: ${message}`,
          'Manual intervention may be required. Run the agent installer or inspect monitoring-agent.service over SSH.',
        )
        return
      }
      this.fail(row.id, steps, message, error instanceof ProvisionError ? error.detail : undefined)
      void rollbackAttempted
    }
  }

  private async verifyAgentSession(
    machineId: string,
    expectedVersion: string,
    since: number,
  ): Promise<boolean> {
    for (let attempt = 0; attempt < 45; attempt += 1) {
      await Bun.sleep(2_000)
      const machine = this.db
        .select({
          agentVersion: machines.agentVersion,
          lastHeartbeatAt: machines.lastHeartbeatAt,
          status: machines.status,
        })
        .from(machines)
        .where(eq(machines.id, machineId))
        .get()
      const session = this.db
        .select({ id: agentSessions.id, startedAt: agentSessions.startedAt })
        .from(agentSessions)
        .where(
          and(
            eq(agentSessions.machineId, machineId),
            gte(agentSessions.startedAt, since),
            isNull(agentSessions.endedAt),
          ),
        )
        .orderBy(desc(agentSessions.startedAt))
        .get()
      const telemetry = this.db
        .select({ id: telemetrySnapshots.id })
        .from(telemetrySnapshots)
        .where(
          and(
            eq(telemetrySnapshots.machineId, machineId),
            gte(telemetrySnapshots.receivedAt, since),
          ),
        )
        .get()
      if (
        machine?.agentVersion === expectedVersion &&
        machine.status === 'online' &&
        (machine.lastHeartbeatAt ?? 0) >= since &&
        session &&
        telemetry
      ) {
        return true
      }
    }
    return false
  }

  private async runOperation(row: typeof provisioningJobs.$inferSelect): Promise<void> {
    const steps = (Array.isArray(row.steps) ? row.steps : []) as Step[]
    try {
      this.ensureNotCancelled(row)
      const action = row.action ? ACTION_MAP.get(row.action) : null
      if (!action) throw new ProvisionError('unknown_action', 'Unknown operation action')
      const machineId = row.machineId as string
      const machine = this.db.select().from(machines).where(eq(machines.id, machineId)).get()
      if (!machine) throw new ProvisionError('machine_missing', 'Machine no longer exists')
      if (action.id === 'wol.wake') {
        await this.runWake(row, steps)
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
      if (
        !this.service.isFingerprintApproved(
          machine.sshHost,
          machine.sshPort,
          machine.sshHostKeyFingerprint,
        )
      ) {
        throw new ProvisionError('host_key_not_approved', 'SSH host key is no longer approved')
      }
      const params = (row.params ?? {}) as Record<string, unknown>
      const target = String(params._target ?? '')
      if (action.id.startsWith('service.')) {
        const allowed = this.db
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
        if (!allowed)
          throw new ProvisionError('target_revoked', 'Service authorization was revoked')
      }
      if (action.id.startsWith('container.')) {
        const allowed = this.db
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
        const backup = this.db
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
      const ssh = this.ssh(
        row,
        row.host as string,
        row.port as number,
        row.username as string,
        row.credentialRef as string,
      )
      const outputs: string[] = []
      for (const planned of plan) {
        this.ensureNotCancelled(row)
        this.setStep(row.id, steps, planned.key, 'running')
        const result = await ssh.run(planned.command, undefined, planned.timeoutMs)
        if (result.stdout) outputs.push(result.stdout)
        if (result.stderr) outputs.push(result.stderr)
        this.recordOutput(row.id, outputs.join('\n'))
        const acceptedDisconnect =
          (action.id === 'system.reboot' || action.id === 'system.shutdown') && result.code === 255
        if (result.code !== 0 && !acceptedDisconnect) {
          throw new ProvisionError(
            'command_failed',
            `${action.name} failed with exit code ${result.code}`,
            result.stderr || result.stdout,
          )
        }
        this.setStep(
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
        this.setStep(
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
          const fresh = this.db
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
        this.setStep(
          row.id,
          steps,
          plan[plan.length - 1]?.key ?? 'execute',
          'completed',
          'New boot ID and authenticated session verified',
        )
      }
      if (action.id === 'system.shutdown') {
        const planned = plan[plan.length - 1]?.key ?? 'execute'
        this.setStep(row.id, steps, planned, 'running', 'Waiting for the agent connection to stop')
        for (let attempt = 0; attempt < 20; attempt += 1) {
          await Bun.sleep(2_000)
          const fresh = this.db
            .select({ status: machines.status, lastHeartbeatAt: machines.lastHeartbeatAt })
            .from(machines)
            .where(eq(machines.id, machineId))
            .get()
          if (!fresh || fresh.status === 'offline' || fresh.status === 'unreachable') break
        }
        this.setStep(
          row.id,
          steps,
          planned,
          'completed',
          'Shutdown accepted; the machine lost connectivity. Physical power state cannot be confirmed.',
        )
      }
      if (action.id.startsWith('management.')) {
        const parsed = parseCapabilityOutput(outputs.join('\n'))
        this.db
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
        this.setStep(
          row.id,
          steps,
          planned,
          'completed',
          'Backup unit executed; restorability is not verified by this action',
        )
      }
      this.succeed(row.id, steps)
    } catch (error) {
      const message = error instanceof ProvisionError ? error.message : (error as Error).message
      this.fail(row.id, steps, message, error instanceof ProvisionError ? error.detail : undefined)
    }
  }

  private async runWake(row: typeof provisioningJobs.$inferSelect, steps: Step[]): Promise<void> {
    const machineId = row.machineId as string
    const wol = this.db.select().from(wolTargets).where(eq(wolTargets.machineId, machineId)).get()
    if (!wol?.enabled)
      throw new ProvisionError('wol_not_configured', 'Wake-on-LAN is not configured')
    const relayId = wol.relayMachineId
    if (!relayId)
      throw new ProvisionError('wol_relay_missing', 'No Wake-on-LAN relay is configured')
    const relay = this.db.select().from(machines).where(eq(machines.id, relayId)).get()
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
    if (
      !this.service.isFingerprintApproved(relay.sshHost, relay.sshPort, relay.sshHostKeyFingerprint)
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
    const ssh = this.ssh(
      relayRow,
      relay.sshHost,
      relay.sshPort,
      relay.sshUsername,
      relay.sshCredentialRef,
    )
    const macHex = wol.macAddress.replaceAll(':', '').toLowerCase()
    const packet = 'ff'.repeat(6) + macHex.repeat(16)
    this.setStep(row.id, steps, 'queued', 'running')
    const command = `python3 -c "import socket; s=socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1); s.sendto(bytes.fromhex('${packet}'), ('${wol.broadcastAddress}', 9))"`
    const result = await ssh.run(command, undefined, 30_000)
    if (result.code !== 0) {
      throw new ProvisionError(
        'wol_send_failed',
        'Unable to send the Wake-on-LAN packet',
        result.stderr,
      )
    }
    this.recordOutput(row.id, 'Magic packet transmitted by the approved relay')
    this.setStep(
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
      const fresh = this.db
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
    this.setStep(row.id, steps, 'queued', 'completed', 'Packet sent and the agent reconnected')
    this.succeed(row.id, steps)
  }

  private releaseSuppression(jobId: string): void {
    this.db
      .update(maintenanceSuppressions)
      .set({ releasedAt: Date.now() })
      .where(
        and(eq(maintenanceSuppressions.jobId, jobId), isNull(maintenanceSuppressions.releasedAt)),
      )
      .run()
  }

  private recordOutput(jobId: string, output: string): void {
    const sanitized = redact(output).slice(-20_000)
    this.db
      .update(provisioningJobs)
      .set({ output: sanitized, updatedAt: Date.now() })
      .where(eq(provisioningJobs.id, jobId))
      .run()
    this.bus.emit('provisioning.changed', { jobId })
  }

  private ssh(
    row: typeof provisioningJobs.$inferSelect,
    host: string,
    port: number,
    username: string,
    credentialRef: string,
  ): { run: (command: string, stdin?: Buffer, timeoutMs?: number) => Promise<SshResult> } {
    const keyPath = path.join(this.config.provisioningKeyDir, credentialRef)
    const temporary = path.join(this.config.provisioningKnownHostsDir, `${row.id}.known_hosts`)
    return {
      run: (command, stdin, timeoutMs = 45_000) =>
        runSsh(
          {
            host,
            port,
            username,
            keyPath,
            knownHostsPath: temporary,
            fingerprint: row.hostKeyFingerprint ?? '',
          },
          command,
          stdin,
          timeoutMs,
        ),
    }
  }

  private ensureNotCancelled(row: typeof provisioningJobs.$inferSelect): void {
    const current = this.db
      .select({ cancelRequested: provisioningJobs.cancelRequested })
      .from(provisioningJobs)
      .where(eq(provisioningJobs.id, row.id))
      .get()
    if (current?.cancelRequested)
      throw new ProvisionError('cancelled', 'Provisioning cancelled by administrator')
  }

  private setStep(
    jobId: string,
    steps: Step[],
    key: string,
    status: Step['status'],
    detail: string | null = null,
  ): void {
    const step = steps.find((entry) => entry.key === key)
    if (step) {
      step.status = status
      step.detail = detail
      step.at = Date.now()
    }
    this.db
      .update(provisioningJobs)
      .set({ steps, updatedAt: Date.now() })
      .where(eq(provisioningJobs.id, jobId))
      .run()
    this.bus.emit('provisioning.changed', { jobId })
  }

  private succeed(jobId: string, steps: Step[]): void {
    this.db
      .update(provisioningJobs)
      .set({
        status: 'completed',
        steps,
        leaseUntil: null,
        finishedAt: Date.now(),
        updatedAt: Date.now(),
      })
      .where(eq(provisioningJobs.id, jobId))
      .run()
    this.releaseSuppression(jobId)
    this.bus.emit('provisioning.changed', { jobId })
    this.logger.info('provisioning.job.completed', { jobId })
  }

  private fail(jobId: string, steps: Step[] | null, message: string, detail?: string): void {
    if (steps) {
      const running = steps.find((step) => step.status === 'running')
      if (running) {
        running.status = 'failed'
        running.detail = redact(detail ?? message).slice(0, 500)
        running.at = Date.now()
      }
    }
    const cancelled = message.toLowerCase().includes('cancelled')
    this.db
      .update(provisioningJobs)
      .set({
        status: cancelled ? 'cancelled' : 'failed',
        ...(steps ? { steps } : {}),
        error: redact(message).slice(0, 1000),
        leaseUntil: null,
        finishedAt: Date.now(),
        updatedAt: Date.now(),
      })
      .where(eq(provisioningJobs.id, jobId))
      .run()
    this.releaseSuppression(jobId)
    const failed = this.db
      .select()
      .from(provisioningJobs)
      .where(eq(provisioningJobs.id, jobId))
      .get()
    if (failed?.rolloutId) {
      const rollout = this.db.select().from(rollouts).where(eq(rollouts.id, failed.rolloutId)).get()
      const options = (rollout?.options ?? {}) as { stopOnFailure?: boolean }
      if (rollout && options.stopOnFailure !== false) {
        this.db.transaction((tx) => {
          tx.update(rollouts)
            .set({ status: 'paused', updatedAt: Date.now() })
            .where(eq(rollouts.id, rollout.id))
            .run()
          tx.update(provisioningJobs)
            .set({ status: 'paused', updatedAt: Date.now() })
            .where(
              and(
                eq(provisioningJobs.rolloutId, rollout.id),
                eq(provisioningJobs.status, 'queued'),
              ),
            )
            .run()
        })
      }
    }
    this.bus.emit('provisioning.changed', { jobId })
    this.logger.warn('provisioning.job.failed', { jobId, error: redact(message) })
  }
}

class ProvisionError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly detail?: string,
  ) {
    super(message)
  }
}

function initialSteps(): Step[] {
  return JOB_STEPS.map(([key, label]) => ({
    key,
    label,
    status: 'pending' as const,
    detail: null,
    at: null,
  }))
}

function isValidHost(host: string): boolean {
  if (host.length < 1 || host.length > 253) return false
  return /^(?=.{1,253}$)[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(host)
}

function isValidCredentialRef(ref: string): boolean {
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(ref)) return false
  return ref !== '.' && ref !== '..' && !ref.includes('..')
}

function fingerprintOf(publicKeyBase64: string): string {
  const digest = createHash('sha256')
    .update(Buffer.from(publicKeyBase64, 'base64'))
    .digest('base64')
  return `SHA256:${digest.replace(/=+$/, '')}`
}

function parseCapabilityOutput(output: string): Record<string, string> {
  const capabilities: Record<string, string> = {}
  for (const line of output.split('\n')) {
    const [key, ...rest] = line.trim().split('=')
    if (key && rest.length) capabilities[key] = rest.join('=').slice(0, 200)
  }
  return capabilities
}

function redact(value: string): string {
  return value
    .replace(/enr_[A-Za-z0-9_-]+/g, 'enr_[redacted]')
    .replace(/mch_[A-Za-z0-9_-]+/g, 'mch_[redacted]')
    .replace(/-----BEGIN [^-]+-----[\s\S]*?-----END [^-]+-----/g, '[redacted key]')
}

async function runCommand(
  command: string[],
  timeoutMs: number,
  stdin?: Buffer,
  env?: Record<string, string>,
): Promise<SshResult> {
  let child: ReturnType<typeof Bun.spawn>
  try {
    child = Bun.spawn(command, {
      stdin: stdin ? 'pipe' : 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...Bun.env, LC_ALL: 'C', ...env },
    })
  } catch (error) {
    return { code: -1, stdout: '', stderr: (error as Error).message, timedOut: false }
  }
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    child.kill()
  }, timeoutMs)
  if (stdin && typeof child.stdin !== 'number' && child.stdin) {
    child.stdin.write(stdin)
    child.stdin.end()
  }
  const stdoutStream = child.stdout as ReadableStream<Uint8Array>
  const stderrStream = child.stderr as ReadableStream<Uint8Array>
  const [stdout, stderr] = await Promise.all([
    new Response(stdoutStream).text(),
    new Response(stderrStream).text(),
  ])
  const code = await child.exited
  clearTimeout(timer)
  return { code, stdout: stdout.slice(0, 200_000), stderr: stderr.slice(0, 20_000), timedOut }
}

async function runSsh(
  options: {
    host: string
    port: number
    username: string
    keyPath: string
    knownHostsPath: string
    fingerprint: string
  },
  command: string,
  stdin?: Buffer,
  timeoutMs = 45_000,
): Promise<SshResult> {
  if (!options.fingerprint) {
    return { code: -1, stdout: '', stderr: 'missing host key fingerprint', timedOut: false }
  }
  // The known-hosts file is materialised from the approved key by the worker's scan step.
  const knownHostsExists = existsSync(options.knownHostsPath)
  if (!knownHostsExists) {
    const scan = await runCommand(
      ['ssh-keyscan', '-T', '8', '-p', String(options.port), options.host],
      15_000,
    )
    if (scan.code !== 0) {
      return { code: -1, stdout: '', stderr: 'host key scan failed', timedOut: false }
    }
    const lines: string[] = []
    for (const line of scan.stdout.split('\n')) {
      const parts = line.trim().split(/\s+/)
      if (parts.length < 3) continue
      const key = parts[2] as string
      if (fingerprintOf(key) !== options.fingerprint) continue
      const marker = options.port === 22 ? options.host : `[${options.host}]:${options.port}`
      lines.push(`${marker} ${parts[1]} ${key}`)
    }
    if (lines.length === 0) {
      return {
        code: -1,
        stdout: '',
        stderr: 'host key no longer matches approved fingerprint',
        timedOut: false,
      }
    }
    mkdirSync(path.dirname(options.knownHostsPath), { recursive: true, mode: 0o700 })
    writeFileSync(options.knownHostsPath, `${lines.join('\n')}\n`, { mode: 0o600 })
  }
  const args = [
    '-o',
    'BatchMode=yes',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    `UserKnownHostsFile=${options.knownHostsPath}`,
    '-o',
    'GlobalKnownHostsFile=/dev/null',
    '-o',
    'IdentitiesOnly=yes',
    '-o',
    'ConnectTimeout=10',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=2',
    '-i',
    options.keyPath,
    '-p',
    String(options.port),
    `${options.username}@${options.host}`,
    '--',
    command,
  ]
  return runCommand(['ssh', ...args], timeoutMs, stdin)
}

function systemdUnit(): string {
  return `[Unit]
Description=Infrastructure Monitoring Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=monitoring-agent
Group=monitoring-agent
ExecStart=/usr/local/bin/monitoring-agent --config /etc/monitoring-agent/agent.json
Restart=always
RestartSec=5
TimeoutStopSec=20
NoNewPrivileges=yes
PrivateTmp=yes
PrivateDevices=no
ProtectSystem=strict
ProtectHome=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
RestrictNamespaces=yes
RestrictRealtime=yes
LockPersonality=yes
MemoryDenyWriteExecute=no
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK
SystemCallFilter=@system-service
SystemCallErrorNumber=EPERM
ReadWritePaths=/var/lib/monitoring-agent /etc/monitoring-agent
CapabilityBoundingSet=
AmbientCapabilities=

[Install]
WantedBy=multi-user.target
`
}
