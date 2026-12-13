#!/usr/bin/env bun
import { createHash, sign } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

type AgentRuntime = 'go' | 'bun'

interface ReleaseEntry {
  version: string
  arch: 'amd64' | 'arm64'
  checksum: string
  sizeBytes: number
  protocolVersion: number
  buildTimestamp: number
  notes: string
  channel: 'stable' | 'legacy'
  artifactFile: string
}

interface ReleaseManifest {
  version?: string
  releases: ReleaseEntry[]
  signature?: string
  signingKey?: string
}

const root = join(import.meta.dir, '..')
const artifactsDir = join(root, 'artifacts/agent')
const manifestPath = join(artifactsDir, 'manifest.json')

function runtimeArgument(): AgentRuntime {
  const explicit = process.argv.find((argument) => argument.startsWith('--runtime='))
  if (explicit) {
    const value = explicit.slice('--runtime='.length)
    if (value === 'go' || value === 'bun') return value
    throw new Error(`Unknown agent runtime: ${value} (expected "go" or "bun")`)
  }
  if (process.argv.includes('--legacy-bun')) return 'bun'
  return 'go'
}

async function readManifest(): Promise<ReleaseManifest | null> {
  if (!existsSync(manifestPath)) return null
  try {
    const parsed = JSON.parse(await readFile(manifestPath, 'utf8')) as ReleaseManifest
    return Array.isArray(parsed.releases) ? parsed : null
  } catch (error) {
    throw new Error(`Existing manifest is not valid JSON: ${String(error)}`)
  }
}

async function goVersion(): Promise<string> {
  const source = await readFile(join(root, 'apps/agent-go/internal/buildinfo/version.go'), 'utf8')
  const match = source.match(/^var Version = "([^"]+)"/m)
  if (!match?.[1]) throw new Error('Could not read the Go agent version')
  return match[1]
}

async function buildGoReleases(version: string): Promise<ReleaseEntry[]> {
  const outDir = join(root, 'apps/agent-go/dist')
  await rm(outDir, { recursive: true, force: true })
  console.log(`building Go agent ${version} (linux amd64 + arm64)`)
  const build = Bun.spawnSync(['./scripts/build.sh'], {
    cwd: join(root, 'apps/agent-go'),
    env: { ...Bun.env, VERSION: version, OUT_DIR: outDir },
    stdout: 'inherit',
    stderr: 'inherit',
  })
  if (build.exitCode !== 0) throw new Error('Go agent build failed')

  const targets = [
    { arch: 'amd64', source: `monitoring-agent-go-${version}-linux-amd64` },
    { arch: 'arm64', source: `monitoring-agent-go-${version}-linux-arm64` },
  ] as const
  const releases: ReleaseEntry[] = []
  for (const target of targets) {
    const source = join(outDir, target.source)
    const artifactFile = `monitoring-agent-${version}-linux-${target.arch}`
    const destination = join(artifactsDir, artifactFile)
    await rm(destination, { force: true })
    await copyFile(source, destination)
    const data = await readFile(destination)
    releases.push({
      version,
      arch: target.arch,
      checksum: createHash('sha256').update(data).digest('hex'),
      sizeBytes: (await stat(destination)).size,
      protocolVersion: 1,
      buildTimestamp: Date.now(),
      notes: `Go agent ${version} for linux ${target.arch}`,
      channel: 'stable',
      artifactFile,
    })
  }
  return releases
}

async function buildBunReleases(version: string): Promise<ReleaseEntry[]> {
  const targets = [
    { bunTarget: 'bun-linux-x64', arch: 'amd64', suffix: 'linux-x64' },
    { bunTarget: 'bun-linux-arm64', arch: 'arm64', suffix: 'linux-arm64' },
  ] as const
  console.log(`building legacy TypeScript agent ${version} (history only)`)
  const releases: ReleaseEntry[] = []
  for (const target of targets) {
    const artifactFile = `monitoring-agent-${version}-${target.suffix}`
    const outfile = join(artifactsDir, artifactFile)
    await rm(outfile, { force: true })
    const build = Bun.spawnSync(
      [
        'bun',
        'build',
        '--compile',
        `--target=${target.bunTarget}`,
        '--minify',
        `--outfile=${outfile}`,
        'apps/agent/src/index.ts',
      ],
      { cwd: root, stdout: 'inherit', stderr: 'inherit' },
    )
    if (build.exitCode !== 0) throw new Error(`Agent build failed for ${target.bunTarget}`)
    const data = await readFile(outfile)
    releases.push({
      version,
      arch: target.arch,
      checksum: createHash('sha256').update(data).digest('hex'),
      sizeBytes: (await stat(outfile)).size,
      protocolVersion: 1,
      buildTimestamp: Date.now(),
      notes: `Legacy TypeScript agent ${version} for linux ${target.arch} (history only)`,
      channel: 'legacy',
      artifactFile,
    })
  }
  return releases
}

const runtime = runtimeArgument()
const existing = await readManifest()
const version =
  runtime === 'go'
    ? await goVersion()
    : (
        JSON.parse(await readFile(join(root, 'apps/agent/package.json'), 'utf8')) as {
          version: string
        }
      ).version
await mkdir(artifactsDir, { recursive: true })

const built = runtime === 'go' ? await buildGoReleases(version) : await buildBunReleases(version)
const releases = existing ? [...existing.releases] : []
for (const release of built) {
  const index = releases.findIndex(
    (entry) => entry.version === release.version && entry.arch === release.arch,
  )
  if (index >= 0) releases[index] = release
  else releases.push(release)
}

const manifest: ReleaseManifest = {
  version: runtime === 'go' ? version : (existing?.version ?? version),
  releases,
}
const privateKeyPath = Bun.env.AGENT_SIGNING_PRIVATE_KEY
if (privateKeyPath && existsSync(privateKeyPath)) {
  const privateKey = await readFile(privateKeyPath, 'utf8')
  const payload = Buffer.from(JSON.stringify(releases))
  manifest.signature = sign(null, payload, privateKey).toString('base64')
  manifest.signingKey = 'AGENT_SIGNING_PRIVATE_KEY'
  console.log('manifest signed')
} else if (Bun.env.NODE_ENV === 'production') {
  throw new Error('AGENT_SIGNING_PRIVATE_KEY must point to an Ed25519 private key in production')
} else {
  console.warn('AGENT_SIGNING_PRIVATE_KEY not set: manifest is unsigned (development only)')
}

await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`wrote ${manifestPath}`)
for (const release of built)
  console.log(
    `${release.arch} ${release.version} ${release.channel} ${release.checksum} ${release.sizeBytes} bytes`,
  )
