import { createHash, randomUUID, verify } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { agentReleases, machines, provisioningJobs } from '@monitoring/database'
import type {
  AgentReleaseDTO,
  AgentUpdatePreviewDTO,
  FleetAgentMachineDTO,
} from '@monitoring/protocol'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import type { EventBus } from '../events.ts'
import type { Logger } from '../logger.ts'

interface ReleaseManifestEntry {
  version: string
  arch: string
  checksum: string
  sizeBytes: number
  protocolVersion: number
  buildTimestamp: number
  notes?: string | null
  channel?: string
  artifactFile: string
}

interface ReleaseManifest {
  releases: ReleaseManifestEntry[]
  signature?: string
}

export class AgentReleaseService {
  constructor(
    private readonly db: import('@monitoring/database').AppDatabase,
    private readonly artifactRoot: string,
    private readonly bus: EventBus,
    private readonly logger: Logger,
    private readonly signingPublicKey?: string,
  ) {}

  async syncFromArtifacts(): Promise<number> {
    const manifestPath = join(this.artifactRoot, 'manifest.json')
    if (!existsSync(manifestPath)) return 0
    let manifest: ReleaseManifest
    try {
      manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as ReleaseManifest
    } catch (error) {
      this.logger.warn('agent_release_manifest_invalid', { error: String(error) })
      return 0
    }
    if (!Array.isArray(manifest.releases)) return 0
    if (!this.verifyManifest(manifest)) {
      this.logger.error('agent_release_manifest_untrusted')
      return 0
    }
    let synced = 0
    for (const entry of manifest.releases) {
      if (
        !entry.version ||
        !['amd64', 'arm64'].includes(entry.arch) ||
        !entry.checksum ||
        !entry.artifactFile
      ) {
        continue
      }
      const artifactPath = join(this.artifactRoot, basename(entry.artifactFile))
      if (!existsSync(artifactPath)) continue
      const actual = createHash('sha256')
        .update(await readFile(artifactPath))
        .digest('hex')
      if (actual !== entry.checksum) {
        this.logger.error('agent_release_checksum_mismatch', {
          version: entry.version,
          arch: entry.arch,
        })
        continue
      }
      await this.db
        .insert(agentReleases)
        .values({
          id: randomUUID(),
          version: entry.version,
          arch: entry.arch,
          checksum: entry.checksum,
          sizeBytes: entry.sizeBytes,
          protocolVersion: entry.protocolVersion,
          buildTimestamp: entry.buildTimestamp,
          notes: entry.notes ?? null,
          channel: entry.channel ?? 'stable',
          artifactPath,
          manifest: JSON.stringify({ ...entry, artifactFile: basename(entry.artifactFile) }),
        })
        .onConflictDoUpdate({
          target: [agentReleases.version, agentReleases.arch],
          set: {
            checksum: entry.checksum,
            sizeBytes: entry.sizeBytes,
            protocolVersion: entry.protocolVersion,
            buildTimestamp: entry.buildTimestamp,
            artifactPath,
            notes: entry.notes ?? null,
            channel: entry.channel ?? 'stable',
            manifest: JSON.stringify({ ...entry, artifactFile: basename(entry.artifactFile) }),
          },
        })
      synced += 1
    }
    if (synced > 0) {
      this.bus.emit('agent.release.changed', { releaseId: randomUUID() })
      this.logger.info('agent_releases_synced', { count: synced })
    }
    return synced
  }

  private verifyManifest(manifest: ReleaseManifest): boolean {
    if (!this.signingPublicKey) {
      if (process.env.NODE_ENV === 'production') {
        this.logger.error('agent_release_public_key_missing')
        return false
      }
      this.logger.warn('agent_release_manifest_unsigned_dev')
      return true
    }
    if (!manifest.signature) return false
    try {
      const value = this.signingPublicKey.trim()
      const key =
        value.includes('BEGIN PUBLIC KEY') || value.includes('BEGIN ED25519')
          ? value.replace(/\\n/g, '\n')
          : readFileSync(value, 'utf8')
      return verify(
        null,
        Buffer.from(JSON.stringify(manifest.releases)),
        key,
        Buffer.from(manifest.signature, 'base64'),
      )
    } catch (error) {
      this.logger.error('agent_release_signature_error', { error: String(error) })
      return false
    }
  }

  list(): AgentReleaseDTO[] {
    const releases = this.db
      .select()
      .from(agentReleases)
      .all()
      .sort((a, b) => {
        const version = compareVersions(b.version, a.version)
        return version !== 0 ? version : b.buildTimestamp - a.buildTimestamp
      })
    const fleet = this.fleet()
    return releases.map((release) => {
      const installed = fleet.filter(
        (machine) =>
          machine.agentVersion === release.version &&
          normalizeArch(machine.architecture) === release.arch,
      ).length
      const failedUpdates =
        this.db
          .select({ count: sql<number>`count(*)` })
          .from(provisioningJobs)
          .where(
            and(
              eq(provisioningJobs.releaseId, release.id),
              eq(provisioningJobs.type, 'update'),
              eq(provisioningJobs.status, 'failed'),
            ),
          )
          .get()?.count ?? 0
      const latest = this.latestCompatible(release.arch)
      return {
        id: release.id,
        version: release.version,
        arch: release.arch,
        checksum: release.checksum,
        sizeBytes: release.sizeBytes,
        protocolVersion: release.protocolVersion,
        buildTimestamp: release.buildTimestamp,
        notes: release.notes,
        channel: release.channel,
        createdAt: release.createdAt,
        installedMachines: installed,
        verified: existsSync(release.artifactPath),
        outdatedMachines:
          latest?.id === release.id
            ? fleet.filter(
                (machine) =>
                  machine.updateAvailable && normalizeArch(machine.architecture) === release.arch,
              ).length
            : 0,
        failedUpdates,
      }
    })
  }

  latestCompatible(arch: string, protocolVersion = 1) {
    return this.db
      .select()
      .from(agentReleases)
      .where(
        and(
          eq(agentReleases.arch, normalizeArch(arch) ?? arch),
          eq(agentReleases.channel, 'stable'),
          eq(agentReleases.protocolVersion, protocolVersion),
        ),
      )
      .all()
      .sort((a, b) => compareVersions(b.version, a.version))[0]
  }

  fleet(): FleetAgentMachineDTO[] {
    const machineRows = this.db.select().from(machines).all()
    const active = this.db
      .select()
      .from(provisioningJobs)
      .where(inArray(provisioningJobs.status, ['queued', 'retrying', 'running']))
      .all()
    const updates = this.db
      .select()
      .from(provisioningJobs)
      .where(eq(provisioningJobs.type, 'update'))
      .orderBy(desc(provisioningJobs.createdAt))
      .all()
    return machineRows.map((machine) => {
      const latest = this.latestCompatible(machine.architecture ?? '')
      const activeJob = active.find((job) => job.machineId === machine.id)
      const lastUpdate = updates.find((job) => job.machineId === machine.id)
      return {
        machineId: machine.id,
        displayName: machine.displayName,
        hostname: machine.hostname,
        status: machine.status,
        provider: machine.provider,
        category: machine.category,
        tags: machine.tags,
        architecture: machine.architecture,
        agentVersion: machine.agentVersion,
        protocolVersion: machine.protocolVersion,
        latestCompatibleReleaseId: latest?.id ?? null,
        latestCompatibleVersion: latest?.version ?? null,
        updateAvailable: Boolean(
          latest &&
            machine.agentVersion &&
            compareVersions(latest.version, machine.agentVersion) > 0,
        ),
        managementEnabled: machine.managementEnabled,
        sshConfigured: Boolean(
          machine.managementEnabled &&
            machine.sshHost &&
            machine.sshUsername &&
            machine.sshCredentialRef &&
            machine.sshHostKeyFingerprint,
        ),
        activeJobId: activeJob?.id ?? null,
        activeJobStatus: activeJob?.status ?? null,
        lastUpdateStatus: lastUpdate?.status ?? null,
        lastUpdateAt: lastUpdate?.finishedAt ?? lastUpdate?.createdAt ?? null,
      }
    })
  }

  preview(input: { releaseId: string; machineIds?: string[] }): AgentUpdatePreviewDTO {
    const release = this.get(input.releaseId)
    if (!release) throw new Error('release_not_found')
    const fleet = this.fleet()
    const selected = input.machineIds?.length
      ? fleet.filter((machine) => input.machineIds?.includes(machine.machineId))
      : fleet
    const eligible: FleetAgentMachineDTO[] = []
    const ineligible: Array<FleetAgentMachineDTO & { reason: string }> = []
    const offline: FleetAgentMachineDTO[] = []
    for (const machine of selected) {
      if (normalizeArch(machine.architecture) !== release.arch) {
        ineligible.push({ ...machine, reason: `Requires ${release.arch} agent` })
      } else if (machine.protocolVersion !== release.protocolVersion) {
        ineligible.push({
          ...machine,
          reason: `Incompatible protocol v${machine.protocolVersion ?? '?'}`,
        })
      } else if (machine.activeJobId) {
        ineligible.push({ ...machine, reason: 'Another operation is active' })
      } else if (!machine.sshConfigured) {
        ineligible.push({ ...machine, reason: 'SSH management is not configured' })
      } else if (machine.status !== 'online' && machine.status !== 'degraded') {
        offline.push(machine)
      } else {
        eligible.push(machine)
      }
    }
    return {
      release: this.list().find((row) => row.id === release.id) as AgentReleaseDTO,
      eligible,
      ineligible,
      offline,
      canaryMachineId: eligible[0]?.machineId ?? null,
    }
  }

  get(id: string) {
    return this.db.select().from(agentReleases).where(eq(agentReleases.id, id)).get()
  }

  latest(arch: string) {
    return this.latestCompatible(arch)
  }
}

export function normalizeArch(arch: string | null | undefined): string | null {
  if (!arch) return null
  if (arch === 'x86_64' || arch === 'x64' || arch === 'amd64') return 'amd64'
  if (arch === 'aarch64' || arch === 'arm64') return 'arm64'
  return arch
}

/** Numeric semantic-version comparison; never lexical. */
export function compareVersions(a: string, b: string): number {
  const parse = (value: string) => {
    const [core, prerelease] = value.replace(/^v/, '').split('-', 2)
    const numbers = (core ?? '').split('.').map((part) => Number.parseInt(part, 10) || 0)
    return { numbers, prerelease: prerelease ?? '' }
  }
  const left = parse(a)
  const right = parse(b)
  for (let index = 0; index < Math.max(left.numbers.length, right.numbers.length); index += 1) {
    const difference = (left.numbers[index] ?? 0) - (right.numbers[index] ?? 0)
    if (difference !== 0) return difference
  }
  if (left.prerelease === right.prerelease) return 0
  if (!left.prerelease) return 1
  if (!right.prerelease) return -1
  return left.prerelease.localeCompare(right.prerelease, undefined, { numeric: true })
}
