/**
 * Semantic version parsing, comparison and release tag helpers.
 *
 * Versions follow SemVer 2.0.0. Build metadata is preserved but ignored for
 * precedence, exactly as the specification requires.
 */
export interface SemVer {
  major: number
  minor: number
  patch: number
  prerelease: string[]
  build: string[]
  raw: string
}

export class SemVerError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SemVerError'
  }
}

const SEMVER_PATTERN =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/

export function parseSemVer(input: string): SemVer {
  const value = input.trim()
  const match = SEMVER_PATTERN.exec(value)
  if (!match) throw new SemVerError(`Invalid semantic version: "${input}"`)
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  if (![major, minor, patch].every(Number.isSafeInteger)) {
    throw new SemVerError(`Semantic version component out of range: "${input}"`)
  }
  const prerelease = match[4] ? match[4].split('.') : []
  for (const identifier of prerelease) {
    if (/^\d+$/.test(identifier) && identifier.length > 1 && identifier.startsWith('0')) {
      throw new SemVerError(`Numeric prerelease identifier has leading zero: "${input}"`)
    }
  }
  for (const identifier of prerelease) {
    if (/^\d+$/.test(identifier) && !Number.isSafeInteger(Number(identifier))) {
      throw new SemVerError(`Prerelease component out of range: "${input}"`)
    }
  }
  return {
    major,
    minor,
    patch,
    prerelease,
    build: match[5] ? match[5].split('.') : [],
    raw: value.replace(/^v/, ''),
  }
}

export function isSemVer(input: string): boolean {
  try {
    parseSemVer(input)
    return true
  } catch {
    return false
  }
}

export function compareSemVer(left: string, right: string): number {
  const a = parseSemVer(left)
  const b = parseSemVer(right)
  return compareParsed(a, b)
}

function compareParsed(a: SemVer, b: SemVer): number {
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1
  }
  if (!a.prerelease.length && !b.prerelease.length) return 0
  if (!a.prerelease.length) return 1
  if (!b.prerelease.length) return -1
  const length = Math.max(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < length; index += 1) {
    const leftPart = a.prerelease[index]
    const rightPart = b.prerelease[index]
    if (leftPart === undefined) return -1
    if (rightPart === undefined) return 1
    if (leftPart === rightPart) continue
    const leftNumeric = /^\d+$/.test(leftPart)
    const rightNumeric = /^\d+$/.test(rightPart)
    if (leftNumeric && rightNumeric) return Number(leftPart) < Number(rightPart) ? -1 : 1
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1
    return leftPart < rightPart ? -1 : 1
  }
  return 0
}

export function formatSemVer(version: Omit<SemVer, 'raw'>): string {
  const core = `${version.major}.${version.minor}.${version.patch}`
  const pre = version.prerelease.length ? `-${version.prerelease.join('.')}` : ''
  const build = version.build.length ? `+${version.build.join('.')}` : ''
  return `${core}${pre}${build}`
}

export type ReleaseChannel = 'stable' | 'beta' | 'legacy'
export const RELEASE_CHANNELS: readonly ReleaseChannel[] = ['stable', 'beta', 'legacy']

export function normalizeReleaseChannel(value: unknown): ReleaseChannel {
  if (value === undefined || value === null || value === '') return 'stable'
  if (value === 'stable' || value === 'beta' || value === 'legacy') return value
  throw new SemVerError(
    `Unknown release channel "${String(value)}". Supported channels: stable, beta, legacy.`,
  )
}

/**
 * Classify a package version when no explicit channel metadata exists. Existing
 * manifests without channel metadata stay stable/legacy as before; prereleases
 * are beta unless explicitly marked legacy.
 */
export function channelForVersion(version: string, declared?: string | null): ReleaseChannel {
  if (declared !== undefined && declared !== null && declared !== '') {
    return normalizeReleaseChannel(declared)
  }
  try {
    const parsed = parseSemVer(version)
    return parsed.prerelease.length > 0 ? 'beta' : 'stable'
  } catch {
    throw new SemVerError(`Cannot classify invalid version "${version}"`)
  }
}

/** Whether an installation on `installedChannel` may be offered `candidate`. */
export function channelAccepts(
  installedChannel: ReleaseChannel,
  candidateChannel: ReleaseChannel,
): boolean {
  if (installedChannel === 'legacy') return candidateChannel === 'legacy'
  if (candidateChannel === 'legacy') return false
  if (installedChannel === 'stable') return candidateChannel === 'stable'
  if (installedChannel === 'beta')
    return candidateChannel === 'stable' || candidateChannel === 'beta'
  return false
}

export function isPrerelease(version: string): boolean {
  return parseSemVer(version).prerelease.length > 0
}

export type ReleaseComponent = 'server' | 'agent'

export interface ReleaseTag {
  component: ReleaseComponent
  version: string
  tag: string
}

export function formatReleaseTag(component: ReleaseComponent, version: string): string {
  const parsed = parseSemVer(version)
  return component === 'server' ? `v${formatSemVer(parsed)}` : `agent-v${formatSemVer(parsed)}`
}

export function parseReleaseTag(tag: string): ReleaseTag {
  const agent = /^agent-v(.+)$/.exec(tag)
  if (agent?.[1]) {
    const parsed = parseSemVer(agent[1])
    return { component: 'agent', version: formatSemVer(parsed), tag }
  }
  const server = /^v(.+)$/.exec(tag)
  if (server?.[1]) {
    const parsed = parseSemVer(server[1])
    return { component: 'server', version: formatSemVer(parsed), tag }
  }
  throw new SemVerError(
    `Invalid release tag "${tag}". Server tags use v<version>; agent tags use agent-v<version>.`,
  )
}
