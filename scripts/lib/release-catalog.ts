import { createHash } from 'node:crypto'
import { OFFICIAL_DISTRIBUTION, releaseAssetUrl } from '../../packages/shared/src/distribution.ts'
import type {
  ReleaseCatalogEntry,
  ReleaseCatalogEnvelope,
  ReleaseCatalogPayload,
} from '../../packages/shared/src/releases.ts'
import { publicKeyFromPrivate, signingKeyIdFor, signPayload } from './release.ts'
import { compareSemVer } from './release-prepare.ts'

export const MAX_CATALOG_ENTRIES = 2000

export function canonicalEntryKey(
  entry: Pick<ReleaseCatalogEntry, 'component' | 'version'>,
): string {
  return `${entry.component}@${entry.version}`
}

function artifactFingerprint(entry: ReleaseCatalogEntry): string {
  return createHash('sha256')
    .update(
      JSON.stringify(
        entry.artifacts
          .map((artifact) => ({
            platform: artifact.platform,
            architecture: artifact.architecture,
            checksum: artifact.checksum,
            sizeBytes: artifact.sizeBytes,
          }))
          .sort((a, b) =>
            `${a.platform}:${a.architecture}`.localeCompare(`${b.platform}:${b.architecture}`),
          ),
      ),
    )
    .digest('hex')
}

export function validateCatalogConsistency(envelope: ReleaseCatalogEnvelope): string[] {
  const errors: string[] = []
  if (envelope.schemaVersion !== 1 || envelope.payload.schemaVersion !== 1) {
    errors.push('Unsupported release catalog schema version')
  }
  const seen = new Set<string>()
  const architectures = new Set(['amd64', 'arm64'])
  for (const entry of envelope.payload.releases) {
    const key = canonicalEntryKey(entry)
    if (seen.has(key)) errors.push(`Duplicate catalog entry: ${key}`)
    seen.add(key)
    if (entry.channel === 'stable' && entry.version.includes('-')) {
      errors.push(`Prerelease ${key} cannot use the stable channel`)
    }
    if (entry.channel === 'beta' && !entry.version.includes('-')) {
      errors.push(`Stable version ${key} cannot use the beta channel`)
    }
    if (!entry.architectures.length) errors.push(`${key} has no architectures`)
    for (const architecture of entry.architectures) {
      if (!architectures.has(architecture))
        errors.push(`${key} has unsupported architecture ${architecture}`)
      const matches = entry.artifacts.filter(
        (artifact) => artifact.architecture === architecture && artifact.platform === 'linux',
      )
      if (matches.length !== 1) {
        errors.push(`${key} must have exactly one linux/${architecture} artifact`)
      }
      for (const artifact of matches) {
        if (!/^[a-f0-9]{64}$/.test(artifact.checksum)) {
          errors.push(`${key} artifact ${artifact.name} has invalid checksum`)
        }
        if (
          !Number.isInteger(artifact.sizeBytes) ||
          artifact.sizeBytes <= 0 ||
          artifact.sizeBytes > 512 * 1024 * 1024
        ) {
          errors.push(`${key} artifact ${artifact.name} has invalid size`)
        }
      }
    }
    if (
      (entry.revokedAt == null) !== !entry.revocationReason &&
      entry.revokedAt != null &&
      !entry.revocationReason
    ) {
      errors.push(`${key} revoked entry is missing a revocation reason`)
    }
  }
  if (envelope.payload.releases.length > MAX_CATALOG_ENTRIES) {
    errors.push(
      `Catalog exceeds maximum ${MAX_CATALOG_ENTRIES} entries; archive old releases first`,
    )
  }
  if (
    envelope.payload.generation !== undefined &&
    (!Number.isInteger(envelope.payload.generation) || envelope.payload.generation < 1)
  ) {
    errors.push('Catalog generation must be a positive integer')
  }
  return errors
}

export interface MergeCatalogOptions {
  existing?: ReleaseCatalogEnvelope | null
  entries: ReleaseCatalogEntry[]
  signingKey: string
  generatedAt?: number
  distribution?: string
  allowOlderVersion?: boolean
  allowRestoreLowerGeneration?: boolean
  artifactBaseUrl?: string
  containerImages?: ReleaseCatalogEntry['containerImages']
  signingKeyId?: string
}

export function mergeReleaseCatalog(options: MergeCatalogOptions): ReleaseCatalogEnvelope {
  const existing = options.existing ?? null
  if (existing) {
    const errors = validateCatalogConsistency(existing)
    if (errors.length) throw new Error(`Existing catalog is invalid:\n  - ${errors.join('\n  - ')}`)
  }
  const releases = new Map<string, ReleaseCatalogEntry>()
  for (const entry of existing?.payload.releases ?? []) {
    releases.set(canonicalEntryKey(entry), structuredClone(entry))
  }
  const additions = options.entries.map((entry) => structuredClone(entry))
  for (const addition of additions) {
    const key = canonicalEntryKey(addition)
    const previous = releases.get(key)
    if (previous) {
      if (artifactFingerprint(previous) !== artifactFingerprint(addition)) {
        throw new Error(
          `Refusing to replace immutable release ${key} with different artifacts. Publish a new version or withdraw the release explicitly.`,
        )
      }
      if (previous.revokedAt && !addition.revokedAt) {
        throw new Error(`Refusing to silently un-revoke ${key}`)
      }
    }
  }
  for (const addition of additions) {
    const key = canonicalEntryKey(addition)
    const sameComponent = [...releases.values()]
      .filter((entry) => entry.component === addition.component)
      .sort((a, b) => compareSemVer(a.version, b.version))
    const newest = sameComponent.at(-1)
    if (
      newest &&
      compareSemVer(addition.version, newest.version) < 0 &&
      !options.allowOlderVersion
    ) {
      throw new Error(
        `Refusing version regression for ${addition.component}: ${addition.version} is older than catalog version ${newest.version}. Use --allow-older-version for a deliberate backfill.`,
      )
    }
    const artifacts = addition.artifacts.map((artifact) => ({
      ...artifact,
      url:
        artifact.url ??
        (options.artifactBaseUrl
          ? `${options.artifactBaseUrl.replace(/\/$/, '')}/${encodeURIComponent(artifact.name)}`
          : releaseAssetUrl(
              addition.component,
              addition.version,
              artifact.name,
              OFFICIAL_DISTRIBUTION,
            )),
    }))
    releases.set(key, {
      ...addition,
      artifacts,
      signingKeyId:
        addition.signingKeyId ?? signingKeyIdFor(publicKeyFromPrivate(options.signingKey)),
      containerImages:
        addition.containerImages ??
        (addition.component === 'server' ? options.containerImages : undefined),
    })
  }
  const sorted = [...releases.values()].sort((a, b) => {
    const component = a.component.localeCompare(b.component)
    return component !== 0 ? component : compareSemVer(a.version, b.version)
  })
  const previousGeneration = existing?.payload.generation ?? 0
  if (previousGeneration < 1 && existing && existing.payload.releases.length > 0) {
    // Legacy schema-1 catalogs without generations are treated as generation 1 on first upgrade.
  }
  const generation = Math.max(previousGeneration, existing ? 1 : 0) + 1
  if (
    existing &&
    existing.payload.generation !== undefined &&
    generation < existing.payload.generation &&
    !options.allowRestoreLowerGeneration
  ) {
    throw new Error('Refusing to publish a lower catalog generation')
  }
  const payload: ReleaseCatalogPayload = {
    schemaVersion: 1,
    generatedAt: options.generatedAt ?? Date.now(),
    releases: sorted,
    generation,
    distribution:
      options.distribution ?? existing?.payload.distribution ?? OFFICIAL_DISTRIBUTION.identity,
    previousGenerationSha256: existing
      ? createHash('sha256').update(JSON.stringify(existing.payload)).digest('hex')
      : undefined,
  }
  const envelope: ReleaseCatalogEnvelope = {
    schemaVersion: 1,
    payload,
    signature: signPayload(payload, options.signingKey),
    signingKeyId: options.signingKeyId ?? signingKeyIdFor(publicKeyFromPrivate(options.signingKey)),
  }
  const errors = validateCatalogConsistency(envelope)
  if (errors.length) throw new Error(`Merged catalog is invalid:\n  - ${errors.join('\n  - ')}`)
  return envelope
}

export function revokeCatalogEntry(
  existing: ReleaseCatalogEnvelope,
  component: 'server' | 'agent',
  version: string,
  reason: string,
  signingKey: string,
  now = Date.now(),
): ReleaseCatalogEnvelope {
  const key = `${component}@${version}`
  const entry = existing.payload.releases.find((candidate) => canonicalEntryKey(candidate) === key)
  if (!entry) throw new Error(`Catalog entry not found: ${key}`)
  return mergeReleaseCatalog({
    existing,
    entries: [{ ...entry, revokedAt: entry.revokedAt ?? now, revocationReason: reason }],
    signingKey,
    generatedAt: now,
  })
}
