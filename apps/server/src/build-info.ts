import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PROTOCOL_VERSION } from '@monitoring/shared/constants.ts'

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

const FALLBACK_VERSION: VersionManifest = {
  schemaVersion: 1,
  server: '0.1.0',
  agent: '0.6.3',
  api: 'v1',
  agentProtocol: 1,
  databaseMigration: '0010_agent_configuration',
  releaseCatalogSchema: 1,
  releaseManifestSchema: 1,
}

let cached: VersionManifest | null = null

export function loadVersionManifest(): VersionManifest {
  if (cached) return cached
  const candidates = [
    process.env.MONITORING_VERSION_FILE,
    resolve(import.meta.dir, '../../../version.json'),
    resolve(process.cwd(), 'version.json'),
    resolve(import.meta.dir, '../version.json'),
  ].filter((value): value is string => Boolean(value))
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    try {
      const parsed = JSON.parse(readFileSync(candidate, 'utf8')) as Partial<VersionManifest>
      if (
        typeof parsed.server === 'string' &&
        typeof parsed.agent === 'string' &&
        typeof parsed.api === 'string' &&
        typeof parsed.databaseMigration === 'string'
      ) {
        cached = { ...FALLBACK_VERSION, ...parsed } as VersionManifest
        return cached
      }
    } catch {
      // Try the next candidate.
    }
  }
  cached = { ...FALLBACK_VERSION }
  return cached
}

export type InstallationMethod =
  | 'docker-compose'
  | 'dokploy'
  | 'native-linux'
  | 'development'
  | 'unknown'

export function normalizeInstallationMethod(value: string | undefined): InstallationMethod {
  switch (value?.trim().toLowerCase()) {
    case 'docker-compose':
    case 'docker':
      return 'docker-compose'
    case 'dokploy':
      return 'dokploy'
    case 'native-linux':
    case 'native':
    case 'systemd':
      return 'native-linux'
    case 'development':
    case 'dev':
      return 'development'
    default:
      return process.env.NODE_ENV === 'production' ? 'unknown' : 'development'
  }
}

export interface ServerBuildInfo {
  application: 'monitoring-server'
  version: string
  gitCommit: string | null
  buildTimestamp: string | null
  channel: 'stable' | 'beta' | 'development'
  releaseId: string | null
  apiVersion: string
  agentProtocol: {
    current: number
    minimum: number
    supported: number[]
  }
  databaseMigration: string
  releaseManifestSchema: number
  releaseCatalogSchema: number
  installationMethod: InstallationMethod
  development: boolean
  verifiedOfficial: boolean
}

function normalizeChannel(value: string | undefined): {
  channel: ServerBuildInfo['channel']
  development: boolean
} {
  if (value === 'stable' || value === 'beta') return { channel: value, development: false }
  if (value === 'development' || value === undefined || value === '') {
    return { channel: 'development', development: true }
  }
  return { channel: 'development', development: true }
}

export function getServerBuildInfo(
  env: Record<string, string | undefined> = process.env,
): ServerBuildInfo {
  const manifest = loadVersionManifest()
  const explicitVersion = env.MONITORING_VERSION?.trim()
  const channelInfo = normalizeChannel(env.MONITORING_BUILD_CHANNEL?.trim().toLowerCase())
  const releaseId = env.MONITORING_RELEASE_ID?.trim() || null
  const development = channelInfo.development
  const rawTimestamp = env.MONITORING_BUILD_TIMESTAMP?.trim()
  let buildTimestamp: string | null = null
  if (rawTimestamp) {
    const parsed = Number(rawTimestamp)
    buildTimestamp = Number.isFinite(parsed)
      ? new Date(parsed < 10_000_000_000 ? parsed * 1000 : parsed).toISOString()
      : rawTimestamp
  }
  return {
    application: 'monitoring-server',
    version: explicitVersion || manifest.server,
    gitCommit: env.MONITORING_BUILD_COMMIT?.trim() || null,
    buildTimestamp,
    channel: channelInfo.channel,
    releaseId,
    apiVersion: manifest.api,
    agentProtocol: {
      current: manifest.agentProtocol,
      minimum: 1,
      supported: [PROTOCOL_VERSION],
    },
    databaseMigration: manifest.databaseMigration,
    releaseManifestSchema: manifest.releaseManifestSchema,
    releaseCatalogSchema: manifest.releaseCatalogSchema,
    installationMethod: normalizeInstallationMethod(env.INSTALLATION_METHOD),
    development,
    // Official verification is established by the signed release distribution,
    // not by unauthenticated runtime environment variables.
    verifiedOfficial: false,
  }
}
