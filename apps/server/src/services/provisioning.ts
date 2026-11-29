import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { AppDatabase } from '@monitoring/database'
import {
  agentReleases,
  machines,
  provisioningJobs,
  sshHostKeys,
  telemetrySnapshots,
} from '@monitoring/database'
import type { ProvisioningJobDTO } from '@monitoring/protocol'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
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
  ): Promise<ProvisioningJobDTO> {
    this.assertEnabled()
    const machine = this.db.select().from(machines).where(eq(machines.id, machineId)).get()
    if (!machine) throw new ProvisioningError('machine_not_found', 'Machine not found', 404)
    const release = this.db
      .select()
      .from(agentReleases)
      .where(eq(agentReleases.id, releaseId))
      .get()
    if (!release) throw new ProvisioningError('release_not_found', 'Agent release not found', 404)
    if (!machine.sshHost || !machine.sshPort || !machine.sshUsername || !machine.sshCredentialRef) {
      throw new ProvisioningError(
        'ssh_not_configured',
        'SSH is not configured for this machine',
        422,
      )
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
          inArray(provisioningJobs.status, ['queued', 'running']),
        ),
      )
      .get()
    if (active)
      throw new ProvisioningError('job_active', 'A provisioning job is already active', 409)
    const now = Date.now()
    const updateJobId = randomUUID()
    this.db
      .insert(provisioningJobs)
      .values({
        id: updateJobId,
        machineId,
        type: 'update',
        status: 'queued',
        steps: [
          {
            key: 'connect',
            label: 'Test SSH connectivity',
            status: 'pending',
            detail: null,
            at: null,
          },
          {
            key: 'artifact',
            label: 'Verify agent artifact',
            status: 'pending',
            detail: null,
            at: null,
          },
          {
            key: 'install',
            label: 'Install new agent binary',
            status: 'pending',
            detail: null,
            at: null,
          },
          {
            key: 'restart',
            label: 'Restart agent service',
            status: 'pending',
            detail: null,
            at: null,
          },
          {
            key: 'verify',
            label: 'Verify reconnection',
            status: 'pending',
            detail: null,
            at: null,
          },
        ],
        host: machine.sshHost,
        port: machine.sshPort,
        username: machine.sshUsername,
        credentialRef: machine.sshCredentialRef,
        hostKeyFingerprint: fingerprint,
        releaseId,
        requestedBy,
        createdAt: now,
        updatedAt: now,
      })
      .run()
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
      const job = this.db
        .select()
        .from(provisioningJobs)
        .where(inArray(provisioningJobs.status, ['queued', 'retrying']))
        .orderBy(provisioningJobs.createdAt)
        .limit(1)
        .get()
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
        `${sudoPrefix}install -d -o monitoring-agent -g monitoring-agent -m 0750 /var/lib/monitoring-agent /etc/monitoring-agent`,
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
        `${sudoPrefix}tee /etc/monitoring-agent/agent.json >/dev/null && ${sudoPrefix}chmod 0600 /etc/monitoring-agent/agent.json`,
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
    try {
      this.ensureNotCancelled(row)
      const host = row.host as string
      const port = row.port as number
      const username = row.username as string
      const credentialRef = row.credentialRef as string
      const machineId = row.machineId as string
      const ssh = this.ssh(row, host, port, username, credentialRef)

      this.setStep(row.id, steps, 'connect', 'running')
      const connect = await ssh.run('true')
      if (connect.code !== 0) throw new ProvisionError('ssh_failed', 'SSH connection failed')
      this.setStep(row.id, steps, 'connect', 'completed')

      this.setStep(row.id, steps, 'artifact', 'running')
      const release = row.releaseId
        ? this.db.select().from(agentReleases).where(eq(agentReleases.id, row.releaseId)).get()
        : null
      if (!release) throw new ProvisionError('release_missing', 'Agent release not found')
      const artifact = readFileSync(release.artifactPath)
      const checksum = createHash('sha256').update(artifact).digest('hex')
      if (checksum !== release.checksum) {
        throw new ProvisionError(
          'artifact_invalid',
          'Agent artifact checksum does not match the release manifest',
        )
      }
      this.setStep(row.id, steps, 'artifact', 'completed')

      this.setStep(row.id, steps, 'install', 'running')
      const sudoPrefix = username === 'root' ? '' : 'sudo -n '
      const temporary = `/tmp/monitoring-agent-update-${row.id}`
      const upload = await ssh.run(`cat > ${temporary}`, artifact, 120_000)
      if (upload.code !== 0)
        throw new ProvisionError('upload_failed', 'Unable to upload agent artifact')
      const backup = await ssh.run(
        `${sudoPrefix}cp /usr/local/bin/monitoring-agent /usr/local/bin/monitoring-agent.previous`,
      )
      if (backup.code !== 0)
        throw new ProvisionError('backup_failed', 'Unable to preserve the current agent binary')
      const install = await ssh.run(
        `${sudoPrefix}install -m 0755 -o root -g root ${temporary} /usr/local/bin/monitoring-agent && rm -f ${temporary}`,
      )
      if (install.code !== 0)
        throw new ProvisionError('install_failed', 'Unable to install new agent binary')
      this.setStep(row.id, steps, 'install', 'completed')

      this.setStep(row.id, steps, 'restart', 'running')
      const restart = await ssh.run(`${sudoPrefix}systemctl restart monitoring-agent.service`)
      if (restart.code !== 0)
        throw new ProvisionError('restart_failed', 'Unable to restart agent service')
      this.setStep(row.id, steps, 'restart', 'completed')

      this.setStep(row.id, steps, 'verify', 'running')
      const restartedAt = Date.now()
      let connected = false
      for (let attempt = 0; attempt < 30; attempt += 1) {
        await Bun.sleep(2_000)
        const machine = this.db
          .select({
            agentVersion: machines.agentVersion,
            lastHeartbeatAt: machines.lastHeartbeatAt,
          })
          .from(machines)
          .where(eq(machines.id, machineId))
          .get()
        if (
          machine?.agentVersion === release.version &&
          machine.lastHeartbeatAt &&
          machine.lastHeartbeatAt >= restartedAt - 5_000
        ) {
          connected = true
          break
        }
      }
      if (!connected) {
        const rollback = await ssh.run(
          `${sudoPrefix}mv /usr/local/bin/monitoring-agent.previous /usr/local/bin/monitoring-agent && ${sudoPrefix}systemctl restart monitoring-agent.service`,
        )
        this.setStep(
          row.id,
          steps,
          'verify',
          'failed',
          'Reconnection timed out; previous binary restored',
        )
        throw new ProvisionError(
          'verify_failed',
          rollback.code === 0
            ? 'Updated agent did not reconnect; rollback was attempted'
            : 'Updated agent did not reconnect and rollback failed',
        )
      }
      await ssh.run(`${sudoPrefix}rm -f /usr/local/bin/monitoring-agent.previous`)
      this.setStep(row.id, steps, 'verify', 'completed', `Agent ${release.version} reconnected`)
      this.succeed(row.id, steps)
    } catch (error) {
      const message = error instanceof ProvisionError ? error.message : (error as Error).message
      this.fail(row.id, steps, message)
    }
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
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
SystemCallFilter=@system-service
SystemCallErrorNumber=EPERM
ReadWritePaths=/var/lib/monitoring-agent
CapabilityBoundingSet=
AmbientCapabilities=

[Install]
WantedBy=multi-user.target
`
}
