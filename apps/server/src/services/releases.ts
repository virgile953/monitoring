import { createHash, randomUUID, verify } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { agentReleases, machines } from '@monitoring/database'
import type { AgentReleaseDTO } from '@monitoring/protocol'
import { and, desc, eq, sql } from 'drizzle-orm'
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
      .orderBy(desc(agentReleases.buildTimestamp))
      .all()
    return releases.map((release) => {
      const installed =
        this.db
          .select({ count: sql<number>`count(*)` })
          .from(machines)
          .where(
            and(
              eq(machines.agentVersion, release.version),
              eq(machines.architecture, release.arch),
            ),
          )
          .get()?.count ?? 0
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
      }
    })
  }

  get(id: string) {
    return this.db.select().from(agentReleases).where(eq(agentReleases.id, id)).get()
  }

  latest(arch: string) {
    return this.db
      .select()
      .from(agentReleases)
      .where(and(eq(agentReleases.arch, arch), eq(agentReleases.channel, 'stable')))
      .orderBy(desc(agentReleases.buildTimestamp))
      .get()
  }
}
