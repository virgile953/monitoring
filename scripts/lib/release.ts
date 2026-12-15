import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from 'node:crypto'
import { chmodSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'

export interface VersionManifest {
  schemaVersion: number
  server: string
  agent: string
  api: string
  agentProtocol: number
  databaseMigration: string
  releaseCatalogSchema: number
  releaseManifestSchema: number
}

export type ReleaseComponentName = 'server' | 'agent' | 'all'
export type ReleaseArchitecture = 'amd64' | 'arm64'
export type ReleaseChannelName = 'stable' | 'beta' | 'legacy'

export const ROOT = resolve(import.meta.dir, '..', '..')
export const SUPPORTED_ARCHITECTURES: ReleaseArchitecture[] = ['amd64', 'arm64']

export function loadVersionManifest(root = ROOT): VersionManifest {
  const path = join(root, 'version.json')
  if (!existsSync(path)) throw new Error(`Missing authoritative version manifest: ${path}`)
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<VersionManifest>
  for (const key of ['server', 'agent', 'api', 'databaseMigration'] as const) {
    if (typeof parsed[key] !== 'string' || !parsed[key]) {
      throw new Error(`version.json is missing string field "${key}"`)
    }
  }
  if (
    parsed.schemaVersion !== 1 ||
    typeof parsed.agentProtocol !== 'number' ||
    typeof parsed.releaseCatalogSchema !== 'number' ||
    typeof parsed.releaseManifestSchema !== 'number'
  ) {
    throw new Error('version.json has unsupported schema or non-numeric protocol fields')
  }
  return parsed as VersionManifest
}

export function parseCliArgs(argv: string[]): {
  flags: Map<string, string | true>
  positional: string[]
} {
  const flags = new Map<string, string | true>()
  const positional: string[] = []
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!
    if (!token.startsWith('--')) {
      positional.push(token)
      continue
    }
    const equals = token.indexOf('=')
    if (equals > 0) {
      flags.set(token.slice(2, equals), token.slice(equals + 1))
      continue
    }
    const key = token.slice(2)
    const next = argv[index + 1]
    if (next !== undefined && !next.startsWith('--')) {
      flags.set(key, next)
      index += 1
    } else {
      flags.set(key, true)
    }
  }
  return { flags, positional }
}

export function flagString(
  flags: Map<string, string | true>,
  name: string,
  fallback?: string,
): string | undefined {
  const value = flags.get(name)
  if (value === undefined) return fallback
  if (value === true) throw new Error(`--${name} requires a value`)
  return value
}

export function resolveGit(root = ROOT, args: string[]): string | null {
  const result = Bun.spawnSync(['git', ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' })
  if (result.exitCode !== 0) return null
  return result.stdout.toString().trim()
}

export function workingTreeClean(root = ROOT): boolean {
  const status = resolveGit(root, ['status', '--porcelain'])
  return status !== null && status.length === 0
}

export function resolveBuildCommit(flags: Map<string, string | true>, root = ROOT): string {
  const explicit = flagString(flags, 'commit')
  const commit = explicit ?? resolveGit(root, ['rev-parse', 'HEAD'])
  if (!commit || !/^[0-9a-f]{7,40}$/i.test(commit)) {
    throw new Error('Unable to determine a valid source revision; pass --commit <sha>')
  }
  if (explicit && resolveGit(root, ['rev-parse', 'HEAD']) !== explicit) {
    // A commit parameter may be a historical revision. It is used for metadata
    // only; the release process must say clearly that it is not HEAD.
    console.warn(`release: metadata revision ${explicit} differs from HEAD`)
  }
  return commit
}

export function resolveBuildTimestamp(
  flags: Map<string, string | true>,
  root = ROOT,
): { epochSeconds: number; iso: string } {
  const explicit = flagString(flags, 'source-date-epoch') ?? Bun.env.SOURCE_DATE_EPOCH
  let seconds: number
  if (explicit !== undefined) {
    seconds = Number.parseInt(explicit, 10)
    if (!Number.isFinite(seconds) || seconds < 0) {
      throw new Error(`SOURCE_DATE_EPOCH/--source-date-epoch must be a non-negative integer`)
    }
  } else {
    const gitTimestamp = resolveGit(root, ['log', '-1', '--format=%ct'])
    seconds = gitTimestamp ? Number.parseInt(gitTimestamp, 10) : 0
    if (!Number.isFinite(seconds) || seconds < 0) seconds = 0
  }
  return { epochSeconds: seconds, iso: new Date(seconds * 1000).toISOString() }
}

export function validateVersionInput(version: string, kind: 'server' | 'agent'): string {
  // Kept independent from the server package to keep release scripts usable
  // without importing application runtime modules.
  const match = version.match(
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/,
  )
  if (!match) throw new Error(`Invalid ${kind} semantic version: ${version}`)
  if (kind === 'agent' && Number(match[1]) === 0 && Number(match[2]) === 0) {
    throw new Error(`Agent version lineage is invalid: ${version}`)
  }
  return version
}

export function channelForVersion(version: string, requested?: string): ReleaseChannelName {
  const channel = (requested ?? 'stable') as ReleaseChannelName
  if (channel === 'legacy') return channel
  if (channel !== 'stable' && channel !== 'beta') {
    throw new Error(`Unknown release channel "${requested}"; expected stable, beta or legacy`)
  }
  const prerelease = version.includes('-')
  if (channel === 'stable' && prerelease) {
    throw new Error(
      `Prerelease ${version} cannot be published on the stable channel; use --channel beta`,
    )
  }
  if (channel === 'beta' && !prerelease) {
    throw new Error(
      `Stable version ${version} cannot be published on the beta channel; use --channel stable`,
    )
  }
  return channel
}

export async function sha256File(path: string): Promise<string> {
  const bytes = await readFile(path)
  return createHash('sha256').update(bytes).digest('hex')
}

export function sha256FileSync(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

export async function ensureCleanOutput(path: string, force: boolean): Promise<void> {
  if (!existsSync(path)) {
    await mkdir(path, { recursive: true })
    return
  }
  const entries = readdirSync(path)
  if (entries.length === 0) return
  if (!force) {
    throw new Error(
      `Release output already exists and is not empty: ${path}\nUse --force only when deliberately rebuilding into this temporary output directory.`,
    )
  }
  await rm(path, { recursive: true, force: true })
  await mkdir(path, { recursive: true })
}

export function resolveSigningPrivateKey(
  env: Record<string, string | undefined>,
  options: { allowEphemeral: boolean; keyName?: string },
): { key: string; ephemeral: boolean } {
  const keyName = options.keyName ?? 'RELEASE_SIGNING_PRIVATE_KEY'
  const candidates = [env[keyName], env.RELEASE_CATALOG_PRIVATE_KEY, env.AGENT_SIGNING_PRIVATE_KEY]
  for (const candidate of candidates) {
    if (!candidate) continue
    if (existsSync(candidate)) return { key: readFileSync(candidate, 'utf8'), ephemeral: false }
    if (candidate.includes('-----BEGIN PRIVATE KEY-----')) {
      return { key: candidate.replace(/\\n/g, '\n'), ephemeral: false }
    }
  }
  if (!options.allowEphemeral) {
    throw new Error(
      `${keyName} is not configured. Provide a path to an Ed25519 private key file or an inline PEM in the environment. Use --dry-run for an ephemeral test-only key.`,
    )
  }
  const { privateKey } = generateKeyPairSync('ed25519')
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    ephemeral: true,
  }
}

export function resolveVerificationPublicKey(
  env: Record<string, string | undefined>,
  file?: string,
): string | undefined {
  const candidates = [
    file,
    env.RELEASE_CATALOG_PUBLIC_KEY,
    env.AGENT_SIGNING_PUBLIC_KEY,
    env.RELEASE_SIGNING_PUBLIC_KEY,
  ]
  for (const candidate of candidates) {
    if (!candidate) continue
    if (existsSync(candidate)) return readFileSync(candidate, 'utf8')
    if (candidate.includes('-----BEGIN PUBLIC KEY-----')) {
      return candidate.replace(/\\n/g, '\n')
    }
  }
  return undefined
}

export function signingKeyIdFor(publicKeyPem: string): string {
  // Normalize surrounding whitespace so the key ID is identical whether the
  // PEM came from createPublicKey(), a file with a trailing newline, or JSON.
  return `ed25519:${createHash('sha256').update(publicKeyPem.trim()).digest('hex').slice(0, 16)}`
}

export function signPayload(payload: unknown, privateKeyPem: string): string {
  return sign(null, Buffer.from(JSON.stringify(payload)), privateKeyPem).toString('base64')
}

export function splitPublicKeys(input: string): string[] {
  const matches = input.match(/-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----/g)
  return matches && matches.length > 0 ? matches : [input]
}

export function verifyPayloadSignature(
  payload: unknown,
  signature: string,
  publicKeyPem: string,
): boolean {
  const data = Buffer.from(JSON.stringify(payload))
  const signatureBytes = Buffer.from(signature, 'base64')
  return splitPublicKeys(publicKeyPem).some((key) => {
    try {
      return verify(null, data, key, signatureBytes)
    } catch {
      return false
    }
  })
}

export function publicKeyFromPrivate(privateKeyPem: string): string {
  return createPublicKey(createPrivateKey(privateKeyPem))
    .export({ type: 'spki', format: 'pem' })
    .toString()
}

export async function walkFiles(root: string): Promise<string[]> {
  const result: string[] = []
  async function visit(dir: string): Promise<void> {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) await visit(full)
      else if (entry.isFile()) result.push(full)
      else if (entry.isSymbolicLink()) {
        throw new Error(`Release staging refuses symbolic links: ${full}`)
      }
    }
  }
  await visit(root)
  return result.sort()
}

export function fixedPermissions(path: string): void {
  const stats = statSync(path)
  if (stats.isDirectory()) chmodSync(path, 0o755)
  else chmodSync(path, 0o644)
}

export async function deterministicTarGz(
  sourceParent: string,
  sourceName: string,
  destination: string,
  epochSeconds: number,
): Promise<void> {
  const script = `
    set -euo pipefail
    tar --sort=name --mtime="@${epochSeconds}" --owner=0 --group=0 --numeric-owner \
      -C "$1" -cf - "$2" | gzip -n > "$3"
  `
  const result = Bun.spawnSync(
    ['bash', '-c', script, 'tar', sourceParent, sourceName, destination],
    {
      stdout: 'pipe',
      stderr: 'pipe',
    },
  )
  if (result.exitCode !== 0) {
    throw new Error(`tar failed: ${result.stderr.toString()}`)
  }
}

export async function copyTreeFiltered(
  source: string,
  destination: string,
  filter: (relativePath: string, name: string) => boolean = () => true,
): Promise<void> {
  if (!existsSync(source)) throw new Error(`Required build input is missing: ${source}`)
  for (const file of await walkFiles(source)) {
    const rel = relative(source, file)
    if (!filter(rel, file)) continue
    const target = join(destination, rel)
    await mkdir(dirname(target), { recursive: true })
    await copyFile(file, target)
  }
}

export async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`)
}

export async function writeChecksums(directory: string, files: string[]): Promise<string> {
  const lines: string[] = []
  for (const name of [...files].sort()) {
    lines.push(`${await sha256File(join(directory, name))}  ${name}`)
  }
  const content = `${lines.join('\n')}\n`
  await writeFile(join(directory, 'checksums.txt'), content)
  return content
}

export async function readChecksums(path: string): Promise<Map<string, string>> {
  const content = await readFile(path, 'utf8')
  const map = new Map<string, string>()
  for (const line of content.split('\n')) {
    if (!line.trim()) continue
    const match = line.match(/^([a-f0-9]{64}) {2}(.+)$/)
    if (!match) throw new Error(`Malformed checksums line: ${line}`)
    if (map.has(match[2]!)) throw new Error(`Duplicate checksum entry: ${match[2]}`)
    map.set(match[2]!, match[1]!)
  }
  return map
}
