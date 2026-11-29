#!/usr/bin/env bun
import { createHash, sign } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const root = join(import.meta.dir, '..')
const version = (
  JSON.parse(await readFile(join(root, 'apps/agent/package.json'), 'utf8')) as { version: string }
).version
const artifactsDir = join(root, 'artifacts/agent')
await mkdir(artifactsDir, { recursive: true })

const targets = [
  { bunTarget: 'bun-linux-x64', arch: 'amd64', suffix: 'linux-x64' },
  { bunTarget: 'bun-linux-arm64', arch: 'arm64', suffix: 'linux-arm64' },
] as const

const releases: Array<Record<string, unknown>> = []
for (const target of targets) {
  const file = `monitoring-agent-${version}-${target.suffix}`
  const outfile = join(artifactsDir, file)
  await rm(outfile, { force: true })
  console.log(`compiling ${file}`)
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
    notes: `Monitoring agent ${version} for linux ${target.arch}`,
    channel: 'stable',
    artifactFile: file,
  })
}

const manifest: Record<string, unknown> = { version, releases }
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

await writeFile(join(artifactsDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`wrote ${join(artifactsDir, 'manifest.json')}`)
for (const release of releases)
  console.log(
    `${String(release.arch)} ${String(release.checksum)} ${String(release.sizeBytes)} bytes`,
  )
