#!/usr/bin/env bun
import { generateKeyPairSync } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import {
  makeServerReleaseUnhealthy,
  verifyRehearsalCatalogEnvelope,
} from './lib/native-systemd-rehearsal-support.ts'
import {
  flagString,
  parseCliArgs,
  publicKeyFromPrivate,
  ROOT,
  signingKeyIdFor,
} from './lib/release.ts'
import { compareSemVer } from './lib/release-prepare.ts'
import { verifyReleaseDirectory } from './lib/release-verify.ts'

function run(
  command: string[],
  options: { cwd?: string; env?: Record<string, string | undefined>; inherit?: boolean } = {},
): string {
  const result = Bun.spawnSync(command, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdout: options.inherit ? 'inherit' : 'pipe',
    stderr: options.inherit ? 'inherit' : 'pipe',
  })
  if (result.exitCode !== 0) {
    const stderr = result.stderr ? result.stderr.toString().trim() : ''
    throw new Error(`${command.join(' ')} failed (${result.exitCode}): ${stderr}`)
  }
  return result.stdout ? result.stdout.toString().trim() : ''
}

function git(args: string[], cwd = ROOT): string {
  return run(['git', ...args], { cwd })
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

const { flags } = parseCliArgs(process.argv.slice(2))
if (flags.get('help')) {
  console.log(`Usage: bun run rehearse:systemd:fixtures --output <dir> [--revision-a <ref>] [--revision-b <ref>]
       [--version-a 0.2.0] [--version-b 0.2.1] [--version-u 0.2.2] [--keep-worktrees]

Builds three temporary signed server release directories for the disposable systemd rehearsal:
- A from one application revision
- B from a genuinely distinct newer application revision
- U from the B revision with a deliberately unhealthy startup bundle and higher version

Uses only a temporary test signing identity under --output. It never pushes or publishes.`)
  process.exit(0)
}
const arch = process.arch === 'arm64' ? 'arm64' : process.arch === 'x64' ? 'amd64' : null
if (!arch) {
  console.error('Unsupported host architecture for rehearsal fixtures')
  process.exit(1)
}
const output = resolve(flagString(flags, 'output') ?? '/tmp/rackonte-systemd-fixtures')
if (existsSync(output) && readdirSync(output).length > 0) {
  console.error(`Refusing non-empty fixture output directory: ${output}`)
  process.exit(1)
}
mkdirSync(output, { recursive: true, mode: 0o755 })

const versionA = flagString(flags, 'version-a') ?? '0.2.0'
const versionB = flagString(flags, 'version-b') ?? '0.2.1'
const versionU = flagString(flags, 'version-u') ?? '0.2.2'
if (compareSemVer(versionA, versionB) >= 0 || compareSemVer(versionB, versionU) >= 0) {
  throw new Error('Fixture versions must strictly increase: version-a < version-b < version-u')
}
let revisionB = flagString(flags, 'revision-b') ?? git(['rev-parse', 'HEAD'])
let revisionA = flagString(flags, 'revision-a')
if (!revisionA) {
  const history = git([
    'log',
    '-S',
    'prepareCoordinatorRelease',
    '--format=%H',
    '--',
    'apps/server/src/services/server-updates/native.ts',
  ])
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  revisionA = history.at(-1)
  if (!revisionA)
    throw new Error('Could not infer a coordinator-capable revision; pass --revision-a')
}
revisionA = git(['rev-parse', `${revisionA}^{commit}`])
revisionB = git(['rev-parse', `${revisionB}^{commit}`])
if (revisionA === revisionB) {
  throw new Error('Revisions A and B must be genuinely distinct application revisions')
}
try {
  git(['cat-file', '-e', `${revisionA}:apps/server/src/services/server-updates/native.ts`])
  git(['cat-file', '-e', `${revisionB}:apps/server/src/services/server-updates/native.ts`])
} catch {
  throw new Error('Both fixture revisions must include the coordinator staging implementation')
}
const diff = Bun.spawnSync(
  [
    'git',
    'diff',
    '--quiet',
    revisionA,
    revisionB,
    '--',
    'apps/server/src',
    'apps/web/src',
    'apps/agent',
    'packages',
  ],
  { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' },
)
if (diff.exitCode === 0) {
  throw new Error(
    'Fixture revisions have identical application source trees; choose distinct --revision-a/--revision-b refs',
  )
}

const signing = generateKeyPairSync('ed25519')
const signingKeyPem = signing.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const publicKeyPem = publicKeyFromPrivate(signingKeyPem)
const signingKeyFile = join(output, 'signing-key.pem')
const publicKeyFile = join(output, 'public-key.pem')
writeFileSync(signingKeyFile, signingKeyPem, { mode: 0o600 })
chmodSync(signingKeyFile, 0o600)
writeFileSync(publicKeyFile, publicKeyPem, { mode: 0o644 })
writeFileSync(
  join(output, 'signing-identity.json'),
  `${JSON.stringify(
    {
      schemaVersion: 1,
      testOnly: true,
      keyId: signingKeyIdFor(publicKeyPem),
      publicKeyFile,
      privateKeyFile: signingKeyFile,
    },
    null,
    2,
  )}\n`,
)

const notesFile = join(output, 'fixture-notes.md')
writeFileSync(
  notesFile,
  `## Added

- Disposable systemd rehearsal build for Rackonte native update verification.

## Compatibility

- Supported Linux ${arch} native archive with unchanged database migrations.

## Upgrade instructions

This is a temporary rehearsal release. Back up the SQLite database, verify the signed catalog and archive, and use the native update coordinator with operator-owned trust configuration.

## Rollback considerations

The verified pre-upgrade database backup and previous release remain available for compatible rollback.
`,
)

const worktrees = join(output, 'worktrees')
const buildRootA = join(output, 'build-a')
const buildRootB = join(output, 'build-b')
const buildRootU = join(output, 'build-u')
mkdirSync(worktrees, { recursive: true })
const worktreeA = join(worktrees, 'revision-a')
const worktreeB = join(worktrees, 'revision-b')
let worktreeACreated = false
let worktreeBCreated = false
const keepWorktrees = Boolean(flags.get('keep-worktrees'))

function installDeps(worktree: string): void {
  console.log(`[fixtures] installing dependencies in ${worktree}`)
  const offline = Bun.spawnSync(['bun', 'install', '--frozen-lockfile', '--offline'], {
    cwd: worktree,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  if (offline.exitCode !== 0) {
    console.log('[fixtures] offline dependency cache incomplete; using normal frozen install')
    run(['bun', 'install', '--frozen-lockfile'], { cwd: worktree })
  }
}

function buildServer(worktree: string, version: string, outputRoot: string): string {
  console.log(`[fixtures] building server ${version} from ${worktree}`)
  run(
    [
      'bun',
      'run',
      'release:build',
      '--component',
      'server',
      '--version',
      version,
      '--channel',
      'stable',
      '--notes-file',
      notesFile,
      '--output',
      outputRoot,
    ],
    {
      cwd: worktree,
      inherit: true,
      env: { ...process.env, RELEASE_SIGNING_PRIVATE_KEY: signingKeyFile },
    },
  )
  return join(outputRoot, 'server', version)
}

try {
  git(['worktree', 'add', '--detach', worktreeA, revisionA])
  worktreeACreated = true
  git(['worktree', 'add', '--detach', worktreeB, revisionB])
  worktreeBCreated = true
  installDeps(worktreeA)
  installDeps(worktreeB)
  const dirA = buildServer(worktreeA, versionA, buildRootA)
  const dirB = buildServer(worktreeB, versionB, buildRootB)
  const dirU = buildServer(worktreeB, versionU, buildRootU)
  const unhealthy = await makeServerReleaseUnhealthy({
    releaseDir: dirU,
    signingKey: signingKeyPem,
    architecture: arch,
  })
  const commitA = git(['rev-parse', revisionA])
  const commitB = git(['rev-parse', revisionB])
  const results = []
  for (const directory of [dirA, dirB, dirU]) {
    const verified = await verifyReleaseDirectory(directory, {
      publicKey: publicKeyPem,
      requireOfficialFiles: true,
    })
    const envelope = JSON.parse(readFileSync(join(directory, 'release-catalog.json'), 'utf8'))
    if (!(await verifyRehearsalCatalogEnvelope(envelope, publicKeyPem))) {
      throw new Error(`Signed catalog verification failed for ${directory}`)
    }
    results.push({
      directory,
      version: verified.version,
      commit: JSON.parse(readFileSync(join(directory, 'server-manifest.json'), 'utf8'))
        .sourceRevision,
    })
  }
  if (results[0]!.commit === results[1]!.commit) {
    throw new Error('Built release A and B unexpectedly share the same source commit')
  }
  const manifest = {
    schemaVersion: 1,
    generatedAt: Date.now(),
    architecture: arch,
    testSigningIdentity: true,
    signingKeyFile,
    publicKeyFile,
    revisionA,
    revisionB,
    releases: {
      a: { directory: dirA, version: versionA, commit: commitA },
      b: { directory: dirB, version: versionB, commit: commitB },
      unhealthy: {
        directory: dirU,
        version: versionU,
        commit: results[2]!.commit,
        arch,
        checksum: unhealthy.checksum,
        sizeBytes: unhealthy.sizeBytes,
      },
    },
  }
  writeFileSync(join(output, 'fixtures.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  const envFile = join(output, 'env.sh')
  writeFileSync(
    envFile,
    [
      '# Generated temporary fixtures for scripts/native-systemd-rehearsal.ts',
      `export SIGNING_KEY_FILE=${shellQuote(signingKeyFile)}`,
      `export PUBLIC_KEY_FILE=${shellQuote(publicKeyFile)}`,
      `export RELEASE_A_DIR=${shellQuote(dirA)}`,
      `export RELEASE_B_DIR=${shellQuote(dirB)}`,
      `export RELEASE_UNHEALTHY_DIR=${shellQuote(dirU)}`,
      `export RACKONTE_REHEARSAL_REPORT_FILE=${shellQuote(join(output, 'report.json'))}`,
      '',
    ].join('\n'),
  )
  console.log('')
  console.log(`Fixtures generated in ${output}`)
  console.log(`A (${versionA}, ${commitA.slice(0, 12)}): ${dirA}`)
  console.log(`B (${versionB}, ${commitB.slice(0, 12)}): ${dirB}`)
  console.log(`U (${versionU}, unhealthy ${arch}): ${dirU}`)
  console.log('Run inside a disposable Linux VM with systemd/polkit:')
  console.log(`  source ${shellQuote(envFile)}`)
  console.log('  export RACKONTE_DISPOSABLE_VM_CONFIRM=yes')
  console.log('  sudo -E bun run rehearse:systemd')
  console.log(`Cleanup: rm -rf ${shellQuote(output)}`)
} finally {
  if (!keepWorktrees) {
    for (const [created, worktree] of [
      [worktreeACreated, worktreeA],
      [worktreeBCreated, worktreeB],
    ] as const) {
      if (!created) continue
      const removed = Bun.spawnSync(['git', 'worktree', 'remove', '--force', '--force', worktree], {
        cwd: ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      })
      if (removed.exitCode !== 0) rmSync(worktree, { recursive: true, force: true })
    }
    git(['worktree', 'prune'])
    rmSync(worktrees, { recursive: true, force: true })
  } else {
    console.log(`Keeping worktrees under ${worktrees}`)
  }
}
