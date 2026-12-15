import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { OFFICIAL_DISTRIBUTION } from '../../packages/shared/src/distribution.ts'
import type {
  ReleaseCatalogEntry,
  ReleaseCatalogEnvelope,
} from '../../packages/shared/src/releases.ts'
import {
  publicKeyFromPrivate,
  sha256File,
  signingKeyIdFor,
  signPayload,
  verifyPayloadSignature,
  walkFiles,
  writeChecksums,
} from './release.ts'
import {
  mergeReleaseCatalog,
  validateCatalogConsistency,
  verifyCatalogEnvelopeWithKeys,
} from './release-catalog.ts'
import { compareSemVer } from './release-prepare.ts'

export interface RehearsalRelease {
  directory: string
  entry: ReleaseCatalogEntry
  releaseJson?: { version: string; commit?: string; official?: boolean }
}

export interface RegisteredArtifact {
  urlPath: string
  url: string
  version: string
  name: string
  file: string
  checksum: string
  sizeBytes: number
  architecture: 'amd64' | 'arm64'
}

function assertSafeSegment(value: string, label: string): void {
  if (
    !value ||
    value.length > 255 ||
    value.includes('/') ||
    value.includes('\\') ||
    value.includes('..') ||
    value.startsWith('.')
  ) {
    throw new Error(`Unsafe rehearsal ${label}: ${JSON.stringify(value)}`)
  }
}

export function artifactUrlPath(version: string, name: string): string {
  assertSafeSegment(version, 'version')
  assertSafeSegment(name, 'artifact name')
  return `/artifacts/${encodeURIComponent(version)}/${encodeURIComponent(name)}`
}

/**
 * Stage each release under a version-specific directory. Production server
 * artifact filenames are identical across versions, so a flat directory would
 * silently overwrite earlier releases.
 */
export async function stageRehearsalArtifacts(
  artifactsRoot: string,
  releases: RehearsalRelease[],
): Promise<{ registered: RegisteredArtifact[]; basePaths: Map<string, string> }> {
  const seenVersions = new Set<string>()
  const seenPaths = new Set<string>()
  const registered: RegisteredArtifact[] = []
  const basePaths = new Map<string, string>()
  mkdirSync(artifactsRoot, { recursive: true, mode: 0o755 })
  for (const release of releases) {
    const { entry, directory } = release
    const version = entry.version
    assertSafeSegment(version, 'version')
    if (seenVersions.has(version)) {
      throw new Error(`Duplicate rehearsal release version ${version}; artifacts would collide`)
    }
    seenVersions.add(version)
    const versionDir = join(artifactsRoot, version)
    if (existsSync(versionDir)) {
      throw new Error(`Rehearsal version directory already exists: ${versionDir}`)
    }
    mkdirSync(versionDir, { recursive: true, mode: 0o755 })
    basePaths.set(version, versionDir)
    for (const artifact of entry.artifacts) {
      assertSafeSegment(artifact.name, 'artifact name')
      const source = join(directory, artifact.name)
      if (!existsSync(source) || !statSync(source).isFile()) {
        throw new Error(`Release ${version} is missing artifact file ${artifact.name}`)
      }
      const stats = statSync(source)
      if (stats.size !== artifact.sizeBytes) {
        throw new Error(`Release ${version} artifact ${artifact.name} size mismatch before staging`)
      }
      const sourceDigest = await sha256File(source)
      if (sourceDigest !== artifact.checksum) {
        throw new Error(
          `Release ${version} artifact ${artifact.name} checksum mismatch before staging`,
        )
      }
      const target = join(versionDir, artifact.name)
      if (existsSync(target)) {
        throw new Error(`Artifact collision detected for ${artifact.name} in ${versionDir}`)
      }
      copyFileSync(source, target)
      const stagedStats = statSync(target)
      const stagedDigest = await sha256File(target)
      if (stagedStats.size !== artifact.sizeBytes || stagedDigest !== artifact.checksum) {
        throw new Error(`Release ${version} artifact ${artifact.name} changed while staging`)
      }
      const urlPath = artifactUrlPath(version, artifact.name)
      if (seenPaths.has(urlPath)) {
        throw new Error(`Duplicate registered rehearsal artifact path ${urlPath}`)
      }
      seenPaths.add(urlPath)
      registered.push({
        urlPath,
        url: '', // filled by caller once the provider port is known
        version,
        name: artifact.name,
        file: target,
        checksum: artifact.checksum,
        sizeBytes: artifact.sizeBytes,
        architecture: artifact.architecture,
      })
    }
  }
  return { registered, basePaths }
}

export function createRehearsalProvider(options: {
  catalogFile: string
  artifactsRoot: string
  registered: RegisteredArtifact[]
}) {
  const registeredByPath = new Map<string, RegisteredArtifact>()
  for (const item of options.registered) {
    if (registeredByPath.has(item.urlPath)) {
      throw new Error(`Duplicate provider artifact path ${item.urlPath}`)
    }
    if (!item.file.startsWith(`${options.artifactsRoot}/`)) {
      throw new Error(`Provider artifact ${item.file} is outside ${options.artifactsRoot}`)
    }
    registeredByPath.set(item.urlPath, item)
  }
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === '/release-catalog.json') {
        if (!existsSync(options.catalogFile)) return new Response(null, { status: 404 })
        return new Response(Bun.file(options.catalogFile), {
          headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
        })
      }
      const entry = registeredByPath.get(url.pathname)
      if (!entry) return new Response(null, { status: 404 })
      if (!existsSync(entry.file)) return new Response(null, { status: 404 })
      return new Response(Bun.file(entry.file), {
        headers: {
          'content-type': 'application/octet-stream',
          'cache-control': 'no-store',
          'content-length': String(entry.sizeBytes),
        },
      })
    },
  })
  const baseUrl = `http://127.0.0.1:${server.port}`
  return {
    server,
    baseUrl,
    catalogUrl: `${baseUrl}/release-catalog.json`,
    stop: () => server.stop(true),
  }
}

export function buildRehearsalCatalog(options: {
  baseUrl: string
  catalogFile: string
  releases: RehearsalRelease[]
  signingKey: string
}): ReleaseCatalogEnvelope {
  const signerKeyId = signingKeyIdFor(publicKeyFromPrivate(options.signingKey))
  let existing: ReleaseCatalogEnvelope | null = null
  const sorted = [...options.releases].sort((a, b) =>
    compareSemVer(a.entry.version, b.entry.version),
  )
  for (const release of sorted) {
    existing = mergeReleaseCatalog({
      existing,
      entries: [release.entry],
      signingKey: options.signingKey,
      signingKeyId: signerKeyId,
      distribution: OFFICIAL_DISTRIBUTION.identity,
      artifactBaseUrl: `${options.baseUrl}/artifacts/${encodeURIComponent(release.entry.version)}`,
    })
  }
  if (!existing) throw new Error('No releases supplied for rehearsal catalog')
  const errors = validateCatalogConsistency(existing)
  if (errors.length) throw new Error(`Invalid rehearsal catalog: ${errors.join('; ')}`)
  writeFileSync(options.catalogFile, `${JSON.stringify(existing, null, 2)}\n`)
  return existing
}

export interface VerifiedProviderArtifact {
  version: string
  component: 'server' | 'agent'
  architecture: 'amd64' | 'arm64'
  name: string
  url: string
  sizeBytes: number
  checksum: string
}

export async function verifyProviderArtifacts(options: {
  baseUrl: string
  releases: RehearsalRelease[]
  publicKey?: string
}): Promise<{
  catalog: ReleaseCatalogEnvelope
  artifacts: VerifiedProviderArtifact[]
}> {
  const catalogUrl = `${options.baseUrl}/release-catalog.json`
  const response = await fetch(catalogUrl, {
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) {
    throw new Error(`Rehearsal catalog fetch failed with HTTP ${response.status}`)
  }
  const text = await response.text()
  if (Buffer.byteLength(text) > 1024 * 1024) {
    throw new Error('Rehearsal catalog exceeds 1 MiB verification limit')
  }
  const catalog = JSON.parse(text) as ReleaseCatalogEnvelope
  const errors = validateCatalogConsistency(catalog)
  if (errors.length) throw new Error(`Rehearsal catalog validation failed: ${errors.join('; ')}`)
  if (options.publicKey && !verifyCatalogEnvelopeWithKeys(catalog, [options.publicKey])) {
    throw new Error('Rehearsal catalog signature verification failed')
  }
  if (catalog.payload.releases.length !== options.releases.length) {
    throw new Error(
      `Rehearsal catalog has ${catalog.payload.releases.length} entries, expected ${options.releases.length}`,
    )
  }
  const verified: VerifiedProviderArtifact[] = []
  const seenPaths = new Set<string>()
  const providerOrigin = new URL(options.baseUrl).origin
  for (const release of options.releases) {
    const entry = catalog.payload.releases.find(
      (item) =>
        item.component === release.entry.component && item.version === release.entry.version,
    )
    if (!entry) {
      throw new Error(
        `Rehearsal catalog is missing ${release.entry.component}@${release.entry.version}`,
      )
    }
    if (entry.releaseId !== release.entry.releaseId) {
      throw new Error(
        `Rehearsal catalog releaseId mismatch for ${entry.version}: ${entry.releaseId} != ${release.entry.releaseId}`,
      )
    }
    for (const expectedArtifact of release.entry.artifacts) {
      const artifact = entry.artifacts.find(
        (item) =>
          item.name === expectedArtifact.name &&
          item.architecture === expectedArtifact.architecture &&
          item.platform === expectedArtifact.platform,
      )
      if (!artifact) {
        throw new Error(
          `Rehearsal catalog entry ${entry.version} is missing artifact ${expectedArtifact.name}`,
        )
      }
      if (
        artifact.checksum !== expectedArtifact.checksum ||
        artifact.sizeBytes !== expectedArtifact.sizeBytes
      ) {
        throw new Error(`Rehearsal catalog metadata mismatch for ${entry.version} ${artifact.name}`)
      }
      if (!artifact.url) throw new Error(`Rehearsal artifact ${artifact.name} has no URL`)
      let url: URL
      try {
        url = new URL(artifact.url)
      } catch {
        throw new Error(`Rehearsal artifact ${artifact.name} has invalid URL`)
      }
      if (url.origin !== providerOrigin) {
        throw new Error(`Rehearsal artifact ${artifact.name} URL is not on the local provider`)
      }
      if (url.username || url.password) {
        throw new Error(`Rehearsal artifact ${artifact.name} URL embeds credentials`)
      }
      const expectedPath = artifactUrlPath(entry.version, artifact.name)
      if (url.pathname !== expectedPath) {
        throw new Error(
          `Rehearsal artifact ${entry.version}/${artifact.name} URL is not version-specific: ${url.pathname} != ${expectedPath}`,
        )
      }
      if (seenPaths.has(url.pathname)) {
        throw new Error(`Rehearsal artifact URL collision at ${url.pathname}`)
      }
      seenPaths.add(url.pathname)
      const artifactResponse = await fetch(artifact.url, {
        redirect: 'error',
        signal: AbortSignal.timeout(120_000),
      })
      if (!artifactResponse.ok) {
        throw new Error(
          `Rehearsal artifact fetch failed for ${entry.version}/${artifact.name}: HTTP ${artifactResponse.status}`,
        )
      }
      const bytes = new Uint8Array(await artifactResponse.arrayBuffer())
      if (bytes.byteLength !== artifact.sizeBytes) {
        throw new Error(
          `Rehearsal artifact size mismatch for ${entry.version}/${artifact.name}: ${bytes.byteLength} != ${artifact.sizeBytes}`,
        )
      }
      const digest = createHash('sha256').update(bytes).digest('hex')
      if (digest !== artifact.checksum) {
        throw new Error(`Rehearsal artifact SHA-256 mismatch for ${entry.version}/${artifact.name}`)
      }
      verified.push({
        version: entry.version,
        component: entry.component as 'server' | 'agent',
        architecture: artifact.architecture,
        name: artifact.name,
        url: artifact.url,
        sizeBytes: artifact.sizeBytes,
        checksum: artifact.checksum,
      })
    }
  }
  return { catalog, artifacts: verified }
}

/**
 * Build a deliberately unhealthy server release used by the real systemd
 * recovery rehearsal. The host-architecture archive fails during startup
 * verification; its catalog checksum/size are updated and re-signed with the
 * temporary rehearsal key so the coordinator still trusts the release metadata
 * while health verification fails and exercises rollback.
 */
export async function makeServerReleaseUnhealthy(options: {
  releaseDir: string
  signingKey: string
  architecture: 'amd64' | 'arm64'
  reason?: string
}): Promise<{ archive: string; checksum: string; sizeBytes: number; archiveBytes: number }> {
  const { releaseDir, signingKey, architecture } = options
  const catalogPath = join(releaseDir, 'release-catalog.json')
  const envelope = JSON.parse(readFileSync(catalogPath, 'utf8')) as ReleaseCatalogEnvelope
  const entry = envelope.payload.releases[0]
  if (!entry || entry.component !== 'server') {
    throw new Error('Unhealthy fixture requires a single server release catalog entry')
  }
  if (entry.artifacts.some((item) => item.architecture === architecture) === false) {
    throw new Error(`Release ${entry.version} has no ${architecture} artifact`)
  }
  const artifact = entry.artifacts.find(
    (item) => item.architecture === architecture && item.platform === 'linux',
  )!
  const archive = join(releaseDir, artifact.name)
  if (!existsSync(archive)) throw new Error(`Missing archive ${archive}`)
  const tempRoot = join(releaseDir, `.unhealthy-${process.pid}-${Date.now()}`)
  mkdirSync(tempRoot, { recursive: true, mode: 0o700 })
  const oldBytes = statSync(archive).size
  try {
    const extract = Bun.spawnSync(['tar', '-xzf', archive, '--no-same-owner', '-C', tempRoot], {
      stdout: 'pipe',
      stderr: 'pipe',
    })
    if (extract.exitCode !== 0) {
      throw new Error(`Failed extracting unhealthy source archive: ${extract.stderr.toString()}`)
    }
    const { readdirSync } = await import('node:fs')
    const entries = readdirSync(tempRoot)
    if (entries.length !== 1) throw new Error('Release archive must have one top-level directory')
    const top = entries[0]!
    const bundle = join(tempRoot, top, 'apps/server/dist/index.js')
    if (!existsSync(bundle)) throw new Error('Release archive is missing apps/server/dist/index.js')
    const original = readFileSync(bundle, 'utf8')
    writeFileSync(
      bundle,
      `throw new Error(${JSON.stringify(options.reason ?? 'Intentional unhealthy native systemd rehearsal release')})\n${original}`,
    )
    const repacked = `${archive}.unhealthy`
    const tar = Bun.spawnSync(['tar', '-czf', repacked, '--no-same-owner', '-C', tempRoot, top], {
      stdout: 'pipe',
      stderr: 'pipe',
    })
    if (tar.exitCode !== 0)
      throw new Error(`Failed repacking unhealthy archive: ${tar.stderr.toString()}`)
    const { renameSync } = await import('node:fs')
    renameSync(repacked, archive)
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
    const leftover = `${archive}.unhealthy`
    if (existsSync(leftover)) rmSync(leftover, { force: true })
  }
  const stats = statSync(archive)
  const checksum = await sha256File(archive)
  artifact.checksum = checksum
  artifact.sizeBytes = stats.size
  const publicKey = publicKeyFromPrivate(signingKey)
  envelope.schemaVersion = 1
  envelope.payload.generatedAt = Date.now()
  envelope.payload.releases = [entry]
  envelope.signature = signPayload(envelope.payload, signingKey)
  envelope.signingKeyId = signingKeyIdFor(publicKey)
  writeFileSync(catalogPath, `${JSON.stringify(envelope, null, 2)}\n`)

  const manifestPath = join(releaseDir, 'server-manifest.json')
  if (existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      artifacts?: Array<{
        name?: string
        architecture?: string
        checksum?: string
        sizeBytes?: number
      }>
    }
    const manifestArtifact = manifest.artifacts?.find(
      (item) => item.name === artifact.name && item.architecture === architecture,
    )
    if (manifestArtifact) {
      manifestArtifact.checksum = checksum
      manifestArtifact.sizeBytes = stats.size
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
    }
  }
  const files = (await walkFiles(releaseDir))
    .map((file) => file.slice(releaseDir.length + 1))
    .filter((name) => name !== 'checksums.txt')
  await writeChecksums(releaseDir, files)
  void oldBytes
  return {
    archive,
    checksum,
    sizeBytes: stats.size,
    archiveBytes: readFileSync(archive).byteLength,
  }
}

export async function verifyRehearsalCatalogEnvelope(
  envelope: ReleaseCatalogEnvelope,
  publicKey: string,
): Promise<boolean> {
  return verifyPayloadSignature(envelope.payload, envelope.signature, publicKey)
}
