#!/usr/bin/env bun
import { existsSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ReleaseCatalogEnvelope, ReleaseCatalogPayload } from '@monitoring/shared/releases.ts'
import {
  channelForVersion,
  flagString,
  loadVersionManifest,
  parseCliArgs,
  publicKeyFromPrivate,
  type ReleaseChannelName,
  ROOT,
  resolveBuildCommit,
  resolveBuildTimestamp,
  resolveSigningPrivateKey,
  resolveVerificationPublicKey,
  validateVersionInput,
  workingTreeClean,
  writeChecksums,
} from './lib/release.ts'
import {
  type BuildOptions,
  buildAgentRelease,
  buildServerRelease,
  readCatalogEnvelope,
} from './lib/release-build.ts'
import {
  releaseDirectoriesFromPath,
  verifyReleaseDirectory,
  verifyReleaseSet,
} from './lib/release-verify.ts'

function requireFlag(flags: Map<string, string | true>, name: string, message: string): string {
  const value = flagString(flags, name)
  if (!value) throw new Error(message)
  return value
}

function selectedComponents(flags: Map<string, string | true>): Array<'server' | 'agent'> {
  const component = flagString(flags, 'component', 'all')
  if (component === 'all') return ['server', 'agent']
  if (component === 'server' || component === 'agent') return [component]
  throw new Error(`--component must be server, agent or all; got "${component}"`)
}

function resolveComponentVersion(
  flags: Map<string, string | true>,
  component: 'server' | 'agent',
  manifest: ReturnType<typeof loadVersionManifest>,
): string {
  const specific = flagString(flags, `version-${component}`)
  const shared = flagString(flags, 'version')
  if (specific && shared) {
    throw new Error(`Specify either --version-${component} or --version, not both`)
  }
  const version = specific ?? shared ?? (component === 'server' ? manifest.server : manifest.agent)
  validateVersionInput(version, component)
  return version
}

function isolatedOutputFlag(flags: Map<string, string | true>, fallback: string): string {
  const out = flagString(flags, 'out')
  const output = flagString(flags, 'output')
  if (out && output && resolve(out) !== resolve(output)) {
    throw new Error('Specify either --out or --output, not both with different values')
  }
  return resolve(out ?? output ?? fallback)
}

function resolveChannel(flags: Map<string, string | true>, version: string): ReleaseChannelName {
  const requested = flagString(flags, 'channel')
  const inferred = requested ?? (version.includes('-') ? 'beta' : 'stable')
  return channelForVersion(version, inferred)
}

function verifyToolchain(component: 'server' | 'agent'): void {
  const bunVersion = Bun.spawnSync(['bun', '--version'], { stdout: 'pipe', stderr: 'pipe' })
  if (bunVersion.exitCode !== 0) throw new Error('Bun is required to build monitoring releases')
  if (component === 'agent') {
    const goVersion = Bun.spawnSync(['go', 'version'], { stdout: 'pipe', stderr: 'pipe' })
    if (goVersion.exitCode !== 0) {
      throw new Error('Go >= 1.23 is required to build agent releases (go was not found on PATH)')
    }
  }
  if (component === 'server' && !existsSync(join(ROOT, 'node_modules'))) {
    throw new Error('Dependencies are not installed. Run `bun install --frozen-lockfile` first.')
  }
}

async function buildCommand(
  flags: Map<string, string | true>,
  options: { ephemeralKey: boolean; allowDirty: boolean; dryRun?: boolean },
): Promise<{ directories: string[]; publicKey?: string }> {
  const manifest = loadVersionManifest()
  const outputRoot = isolatedOutputFlag(flags, join(ROOT, 'dist/releases'))
  const components = selectedComponents(flags)
  const commit = resolveBuildCommit(flags)
  const timestamp = resolveBuildTimestamp(flags)
  const clean = workingTreeClean()
  if (!options.allowDirty && !clean) {
    throw new Error(
      'Working tree is not clean. Commit changes before an official release build, or pass --allow-dirty for an explicitly development-only build.',
    )
  }
  if (!clean) {
    console.warn(
      'release: working tree is dirty; this build will be marked development/non-official',
    )
  }
  const signing = resolveSigningPrivateKey(Bun.env, {
    allowEphemeral: options.ephemeralKey,
    keyName: 'RELEASE_SIGNING_PRIVATE_KEY',
  })
  if (signing.ephemeral && !options.allowDirty) {
    throw new Error(
      'An ephemeral test signing key can only be used for dry-runs or explicitly development builds (--allow-dirty)',
    )
  }
  const common = {
    outputRoot,
    commit,
    epochSeconds: timestamp.epochSeconds,
    timestampIso: timestamp.iso,
    signingKey: signing.key,
    ephemeralSigningKey: signing.ephemeral,
    force: Boolean(flags.get('force')),
    allowDirty: options.allowDirty || signing.ephemeral,
    notes: flagString(flags, 'notes'),
    notesFile: flagString(flags, 'notes-file'),
  }
  const directories: string[] = []
  for (const component of components) {
    verifyToolchain(component)
    const version = resolveComponentVersion(flags, component, manifest)
    const channel = resolveChannel(flags, version)
    const optionsForComponent: BuildOptions = { ...common, version, channel }
    const result =
      component === 'server'
        ? await buildServerRelease(optionsForComponent)
        : await buildAgentRelease(optionsForComponent)
    directories.push(result.directory)
    console.log(
      `release: built ${component} ${version} (${channel}) in ${result.directory}` +
        (signing.ephemeral ? ' with ephemeral test key (not official)' : ''),
    )
  }
  const publicKey = publicKeyFromPrivate(signing.key)
  if (options.dryRun) {
    await writeFile(join(outputRoot, 'dry-run-public-key.pem'), publicKey)
  }
  return { directories, publicKey }
}

async function manifestCommand(flags: Map<string, string | true>): Promise<void> {
  const directory = resolve(
    requireFlag(flags, 'release', 'release:manifest requires --release <release-directory>'),
  )
  const catalogPath = join(directory, 'release-catalog.json')
  if (!existsSync(catalogPath)) {
    throw new Error(`No existing release catalog found at ${catalogPath}; run release:build first`)
  }
  const envelope = await readCatalogEnvelope(catalogPath)
  const signing = resolveSigningPrivateKey(Bun.env, {
    allowEphemeral: false,
    keyName: 'RELEASE_SIGNING_PRIVATE_KEY',
  })
  const { signPayload } = await import('./lib/release.ts')
  const payload: ReleaseCatalogPayload = envelope.payload
  const next: ReleaseCatalogEnvelope = {
    schemaVersion: envelope.schemaVersion,
    payload,
    signature: signPayload(payload, signing.key),
    signingKeyId: envelope.signingKeyId,
  }
  await writeFile(catalogPath, `${JSON.stringify(next, null, 2)}\n`)
  const files = (await import('./lib/release.ts')).walkFiles
  const list = (await files(directory)).map((file) => file.slice(directory.length + 1))
  await writeChecksums(directory, list)
  console.log(
    `release: manifest refreshed for ${payload.releases[0]?.component}@${payload.releases[0]?.version}`,
  )
}

async function verifyCommand(
  flags: Map<string, string | true>,
  positional: string[],
): Promise<void> {
  const path = resolve(
    positional[0]
      ? positional[0]
      : isolatedOutputFlag(flags, flagString(flags, 'path', join(ROOT, 'dist/releases'))!),
  )
  const publicKey = resolveVerificationPublicKey(
    Bun.env,
    flagString(flags, 'public-key') ?? flagString(flags, 'key'),
  )
  const results = await verifyReleaseSet(path, {
    publicKey,
    allowUnsigned: Boolean(flags.get('allow-unsigned')),
    requireOfficialFiles: Boolean(flags.get('require-official')),
  })
  for (const result of results) {
    console.log(
      `ok ${result.component}@${result.version} channel=${result.channel} files=${result.files} catalogSigned=${result.catalogSigned} legacyManifestSigned=${result.legacyManifestSigned ?? 'n/a'} official=${result.official}`,
    )
  }
}

async function dryRunCommand(flags: Map<string, string | true>): Promise<void> {
  const explicitOut = flags.has('out') || flags.has('output')
  const outputRoot = isolatedOutputFlag(
    flags,
    join(tmpdir(), `monitoring-release-dry-run-${Date.now()}`),
  )
  if (!explicitOut) flags.set('out', outputRoot)
  const keep = Boolean(flags.get('keep'))
  let succeeded = false
  try {
    console.log('release: preflight (development dry-run; ephemeral test signature)')
    const protocol = Bun.spawnSync(['bun', 'run', 'test:protocol'], {
      cwd: ROOT,
      stdout: 'inherit',
      stderr: 'inherit',
    })
    if (protocol.exitCode !== 0) throw new Error('Protocol compatibility preflight failed')
    const { publicKey } = await buildCommand(flags, {
      ephemeralKey: true,
      allowDirty: true,
      dryRun: true,
    })
    if (!publicKey) throw new Error('Dry-run did not produce a verification key')
    const results = await verifyReleaseSet(outputRoot, { publicKey })
    for (const result of results) {
      console.log(
        `dry-run verified ${result.component}@${result.version} signed=${result.catalogSigned}`,
      )
    }
    console.log(`release: dry-run completed in ${outputRoot} (no publication performed)`)
    succeeded = true
  } finally {
    if (!keep && !explicitOut && succeeded) await rm(outputRoot, { recursive: true, force: true })
  }
}

const [command = 'help', ...rest] = process.argv.slice(2)
const { flags, positional } = parseCliArgs(rest)

try {
  switch (command) {
    case 'build':
    case 'package': {
      const allowDirty = Boolean(flags.get('allow-dirty'))
      const ephemeral = Boolean(flags.get('ephemeral-key'))
      const { directories, publicKey } = await buildCommand(flags, {
        ephemeralKey: ephemeral,
        allowDirty: allowDirty || ephemeral,
      })
      if (publicKey && (ephemeral || allowDirty)) {
        const outDir = isolatedOutputFlag(flags, join(ROOT, 'dist/releases'))
        await writeFile(join(outDir, 'test-public-key.pem'), publicKey)
      }
      const verifyKey = resolveVerificationPublicKey(
        Bun.env,
        flagString(flags, 'public-key') ?? flagString(flags, 'key'),
      )
      if (verifyKey || ephemeral) {
        for (const directory of directories) {
          const result = await verifyReleaseDirectory(directory, {
            publicKey: verifyKey ?? publicKey,
            allowUnsigned: Boolean(flags.get('allow-unsigned')) || ephemeral,
          })
          console.log(`release: verified ${result.component}@${result.version}`)
        }
      } else {
        console.warn(
          'release: verify skipped because no trusted verification public key was provided',
        )
      }
      break
    }
    case 'manifest':
      await manifestCommand(flags)
      break
    case 'verify':
      await verifyCommand(flags, positional)
      break
    case 'dry-run':
      await dryRunCommand(flags)
      break
    case 'inspect': {
      const path = resolve(flagString(flags, 'path', join(ROOT, 'dist/releases'))!)
      const env = await readCatalogEnvelope(
        join(releaseDirectoriesFromPath(path)[0] ?? path, 'release-catalog.json'),
      )
      console.log(JSON.stringify(env, null, 2))
      break
    }
    default:
      console.log(`Usage:
  bun run release:build [--component server|agent|all] [--version <semver>] [--channel stable|beta|legacy] [--out <dir>|--output <dir>]
  bun run release:build:server / release:build:agent ...
  bun run release:manifest --release <dir>
  bun run release:verify [<path>] [--out <dir>|--output <dir>] [--public-key <pem-file>] [--allow-unsigned]
  bun run release:dry-run [--component ...] [--out <dir>|--output <dir>] [--keep]
  bun run release:package ...
`)
      if (command !== 'help') process.exitCode = 1
  }
} catch (error) {
  console.error(`release: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
