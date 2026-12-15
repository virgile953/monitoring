import { existsSync, readdirSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import type { ReleaseCatalogEnvelope } from '../../packages/shared/src/releases.ts'
import { channelForVersion, isSemVer } from '../../packages/shared/src/semver.ts'
import { readChecksums, sha256File, verifyPayloadSignature } from './release.ts'

export interface VerifyOptions {
  allowUnsigned?: boolean
  publicKey?: string
  requireOfficialFiles?: boolean
}

export interface VerifiedRelease {
  directory: string
  component: string
  version: string
  channel: string
  files: number
  catalogSigned: boolean
  legacyManifestSigned?: boolean
  official: boolean
}

function assertFile(path: string): void {
  if (!existsSync(path) || !statSync(path).isFile() || statSync(path).isSymbolicLink()) {
    throw new Error(`Release set is incomplete: missing regular file ${path}`)
  }
}

function requireValue(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

export async function verifyReleaseDirectory(
  directory: string,
  options: VerifyOptions,
): Promise<VerifiedRelease> {
  const root = resolve(directory)
  const checksumsPath = join(root, 'checksums.txt')
  assertFile(checksumsPath)
  const checksums = await readChecksums(checksumsPath)
  if (checksums.size === 0) throw new Error(`Release ${root} has an empty checksums.txt`)

  for (const [name, checksum] of checksums) {
    if (name.includes('..') || name.startsWith('/') || name.includes('\\')) {
      throw new Error(`Release checksum entry contains an unsafe path: ${name}`)
    }
    const file = join(root, name)
    assertFile(file)
    const actual = await sha256File(file)
    if (actual !== checksum) {
      throw new Error(`Checksum mismatch for ${name}: expected ${checksum}, got ${actual}`)
    }
  }

  const catalogPath = join(root, 'release-catalog.json')
  assertFile(catalogPath)
  const envelope = JSON.parse(await readFile(catalogPath, 'utf8')) as ReleaseCatalogEnvelope
  requireValue(envelope.schemaVersion === 1, 'Unsupported release catalog schema version')
  requireValue(
    envelope.payload &&
      envelope.payload.schemaVersion === 1 &&
      Array.isArray(envelope.payload.releases),
    'Release catalog payload is invalid',
  )
  requireValue(
    envelope.payload.releases.length === 1,
    'Release set must contain exactly one catalog entry',
  )
  const entry = envelope.payload.releases[0]!
  requireValue(
    (entry.component === 'server' || entry.component === 'agent') &&
      typeof entry.version === 'string' &&
      typeof entry.channel === 'string' &&
      Array.isArray(entry.artifacts) &&
      entry.artifacts.length > 0,
    'Release catalog entry is incomplete',
  )
  requireValue(entry.sourceRevision.length >= 7, 'Release catalog source revision is missing')
  requireValue(isSemVer(entry.version), `Invalid release version in catalog: ${entry.version}`)
  requireValue(
    entry.channel === 'stable' || entry.channel === 'beta' || entry.channel === 'legacy',
    `Invalid release channel in catalog: ${entry.channel}`,
  )
  if (channelForVersion(entry.version) === 'beta') {
    requireValue(
      entry.channel !== 'stable',
      `Prerelease ${entry.version} must not be classified on the stable channel`,
    )
  }
  for (const artifact of entry.artifacts) {
    requireValue(
      artifact.platform === 'linux' &&
        (artifact.architecture === 'amd64' || artifact.architecture === 'arm64'),
      `Unsupported artifact platform or architecture for ${artifact.name}`,
    )
    requireValue(
      /^[a-f0-9]{64}$/.test(artifact.checksum),
      `Invalid artifact checksum for ${artifact.name}`,
    )
    requireValue(
      Number.isSafeInteger(artifact.sizeBytes) && artifact.sizeBytes > 0,
      `Invalid artifact size for ${artifact.name}`,
    )
    requireValue(
      typeof artifact.name === 'string' &&
        artifact.name.length > 0 &&
        !artifact.name.includes('/') &&
        !artifact.name.includes('\\') &&
        !artifact.name.includes('..'),
      'Unsafe artifact filename in catalog',
    )
  }

  let catalogSigned = false
  if (!envelope.signature) {
    if (!options.allowUnsigned) {
      throw new Error(
        `Release ${entry.component}@${entry.version} is unsigned. Official release verification requires a signed catalog and a trusted public key.`,
      )
    }
  } else {
    if (!options.publicKey) {
      throw new Error(
        'Cannot verify signed release catalog: no trusted public key configured (--public-key or RELEASE_CATALOG_PUBLIC_KEY).',
      )
    }
    if (!verifyPayloadSignature(envelope.payload, envelope.signature, options.publicKey)) {
      throw new Error(
        `Release catalog signature verification failed for ${entry.component}@${entry.version}; unexpected signing identity or modified metadata`,
      )
    }
    catalogSigned = true
  }

  for (const artifact of entry.artifacts) {
    const file = join(root, artifact.name)
    if (!checksums.has(artifact.name)) {
      throw new Error(`Artifact ${artifact.name} is not listed in checksums.txt`)
    }
    assertFile(file)
    const stats = statSync(file)
    if (stats.size !== artifact.sizeBytes) {
      throw new Error(
        `Artifact size mismatch for ${artifact.name}: expected ${artifact.sizeBytes}, got ${stats.size}`,
      )
    }
    const actual = await sha256File(file)
    if (actual !== artifact.checksum) {
      throw new Error(`Artifact checksum mismatch for ${artifact.name}`)
    }
  }
  assertFile(join(root, 'sbom.spdx.json'))
  requireValue(
    (await readFile(join(root, 'sbom.spdx.json'), 'utf8')).includes('SPDX-2.3'),
    'SBOM must be an SPDX 2.3 document',
  )

  let legacyManifestSigned: boolean | undefined
  let official = false
  if (entry.component === 'agent') {
    const manifestPath = join(root, 'manifest.json')
    assertFile(manifestPath)
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
      version?: string
      releases?: Array<{
        version: string
        arch: string
        checksum: string
        sizeBytes: number
        protocolVersion: number
        artifactFile: string
        channel?: string
      }>
      signature?: string
      signingKey?: string
    }
    requireValue(
      Array.isArray(manifest.releases) && manifest.releases.length > 0,
      'Agent manifest has no releases',
    )
    for (const release of manifest.releases) {
      requireValue(
        release.version === entry.version,
        'Agent manifest version does not match catalog',
      )
      const file = join(root, release.artifactFile)
      assertFile(file)
      const stats = statSync(file)
      requireValue(
        stats.size === release.sizeBytes,
        `Agent manifest size mismatch for ${release.artifactFile}`,
      )
      const checksum = await sha256File(file)
      requireValue(
        checksum === release.checksum,
        `Agent manifest checksum mismatch for ${release.artifactFile}`,
      )
      requireValue(release.protocolVersion === 1, 'Agent manifest protocolVersion must be 1')
    }
    if (!manifest.signature) {
      if (!options.allowUnsigned) {
        throw new Error(
          `Agent release ${entry.version} has an unsigned legacy manifest. Official releases require a signature.`,
        )
      }
      legacyManifestSigned = false
    } else {
      if (!options.publicKey) {
        throw new Error('Cannot verify signed agent manifest: no trusted public key configured')
      }
      const valid = verifyPayloadSignature(manifest.releases, manifest.signature, options.publicKey)
      if (!valid) {
        throw new Error(
          `Legacy agent manifest signature verification failed for ${entry.version}; unexpected signing identity or modified artifact metadata`,
        )
      }
      legacyManifestSigned = true
    }
    const file = join(root, 'release-catalog.json')
    const parsed = JSON.parse(await readFile(file, 'utf8')) as {
      payload?: { releases?: Array<{ notes?: string }> }
    }
    official = !parsed.payload?.releases?.some((item) => item.notes?.includes('Development'))
  } else {
    const manifestPath = join(root, 'server-manifest.json')
    assertFile(manifestPath)
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
      component?: string
      version?: string
      official?: boolean
    }
    requireValue(manifest.component === 'server', 'server-manifest.json component mismatch')
    requireValue(manifest.version === entry.version, 'server-manifest.json version mismatch')
    official = manifest.official === true
  }

  if (options.requireOfficialFiles && !catalogSigned) {
    throw new Error('Official release verification requires a signed release catalog')
  }

  return {
    directory: root,
    component: entry.component,
    version: entry.version,
    channel: entry.channel,
    files: checksums.size,
    catalogSigned,
    legacyManifestSigned,
    official,
  }
}

export function releaseDirectoriesFromPath(path: string): string[] {
  const resolved = resolve(path)
  if (existsSync(join(resolved, 'checksums.txt'))) return [resolved]
  const directories: string[] = []
  for (const component of ['server', 'agent']) {
    const componentDir = join(resolved, component)
    if (!existsSync(componentDir)) continue
    for (const version of readdirSync(componentDir).sort()) {
      const candidate = join(componentDir, version)
      if (existsSync(join(candidate, 'checksums.txt'))) directories.push(candidate)
    }
  }
  return directories
}

export async function verifyReleaseSet(
  path: string,
  options: VerifyOptions,
): Promise<VerifiedRelease[]> {
  const directories = releaseDirectoriesFromPath(path)
  if (directories.length === 0) {
    throw new Error(`No release directories with checksums.txt found under ${resolve(path)}`)
  }
  const results: VerifiedRelease[] = []
  for (const directory of directories) {
    results.push(await verifyReleaseDirectory(directory, options))
  }
  return results
}

export function releaseRelativeName(directory: string): string {
  return relative(process.cwd(), directory)
}
