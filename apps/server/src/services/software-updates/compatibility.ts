import type { UpdateAvailabilityState } from '@monitoring/protocol'
import type { ReleaseCatalogEntry } from '@monitoring/shared/releases.ts'
import {
  channelAccepts,
  compareSemVer,
  isPrerelease,
  isSemVer,
  parseSemVer,
  type ReleaseChannel,
} from '@monitoring/shared/semver.ts'

export interface ResolvedAvailability {
  latestVersion?: string | null
  state: UpdateAvailabilityState
  release: ReleaseCatalogEntry | null
  availableVersion: string | null
  compatible: boolean
  reasons: string[]
}

export function normalizeArchitecture(
  architecture: string | null | undefined,
): 'amd64' | 'arm64' | null {
  if (!architecture) return null
  const value = architecture.toLowerCase()
  if (value === 'x86_64' || value === 'amd64' || value === 'x64') return 'amd64'
  if (value === 'aarch64' || value === 'arm64') return 'arm64'
  return null
}

function latestEntry(
  entries: ReleaseCatalogEntry[],
  predicate: (entry: ReleaseCatalogEntry) => boolean,
): ReleaseCatalogEntry | null {
  const matches = entries.filter(predicate)
  matches.sort((a, b) => compareSemVer(b.version, a.version))
  return matches[0] ?? null
}

export function resolveServerAvailability(input: {
  installedVersion: string
  channel: ReleaseChannel
  entries: ReleaseCatalogEntry[]
}): ResolvedAvailability {
  const candidate = latestEntry(
    input.entries,
    (entry) =>
      entry.component === 'server' &&
      !entry.revokedAt &&
      channelAccepts(input.channel, entry.channel) &&
      entry.platforms.includes('linux') &&
      entry.artifacts.some(
        (a) => a.platform === 'linux' && a.architecture === normalizeArchitecture(process.arch),
      ) &&
      (!entry.protocolRange ||
        (entry.protocolRange.minimum <= 1 && entry.protocolRange.maximum >= 1)),
  )
  if (!candidate) {
    return {
      state: 'artifact_unavailable',
      release: null,
      availableVersion: null,
      compatible: false,
      reasons: ['No server release information for this channel'],
    }
  }
  const relation = compareSemVer(candidate.version, input.installedVersion)
  if (relation > 0) {
    return {
      state: 'update_available',
      release: candidate,
      availableVersion: candidate.version,
      compatible: true,
      reasons: [],
    }
  }
  if (relation === 0) {
    return {
      state:
        isPrerelease(input.installedVersion) && input.channel === 'stable'
          ? 'prerelease_installed'
          : 'up_to_date',
      release: candidate,
      availableVersion: candidate.version,
      compatible: true,
      reasons: [],
    }
  }
  return {
    state: 'newer_version_installed',
    release: candidate,
    availableVersion: candidate.version,
    compatible: true,
    reasons: [],
  }
}

export type ArtifactAvailability =
  'absent' | 'not_downloaded' | 'ready' | 'verification_failed' | 'failed'

interface AgentInput {
  installedVersion: string | null
  channel: ReleaseChannel
  architecture: string | null | undefined
  os: string | null | undefined
  protocolVersion: number | null | undefined
  installedServerVersion: string
  entries: ReleaseCatalogEntry[]
  artifactAvailability: (
    entry: ReleaseCatalogEntry,
    architecture: 'amd64' | 'arm64',
  ) => ArtifactAvailability
}
export function resolveAgentAvailability(input: AgentInput): ResolvedAvailability {
  const entries = [...input.entries].sort(
    (a, b) => compareSemVer(b.version, a.version) || a.releaseId.localeCompare(b.releaseId),
  )
  let newest: ResolvedAvailability | undefined
  for (const entry of entries) {
    const result = resolveSingle({ ...input, entries: [entry] })
    if (!result.release) continue
    newest ??= result
    if (result.compatible)
      return {
        ...result,
        latestVersion: newest.availableVersion,
        reasons: result === newest ? result.reasons : [...newest.reasons, ...result.reasons],
      }
  }
  return newest ?? resolveSingle({ ...input, entries: [] })
}
function resolveSingle(input: AgentInput): ResolvedAvailability {
  if (!input.installedVersion || !isSemVer(input.installedVersion)) {
    return {
      state: 'manual_installation_required',
      release: null,
      availableVersion: null,
      compatible: false,
      reasons: ['Agent version is not reported; enroll or reinstall the agent manually'],
    }
  }
  const os = (input.os ?? 'linux').toLowerCase()
  const isLinux =
    !os.trim() ||
    /linux|ubuntu|debian|alpine|fedora|centos|rhel|rocky|alma|arch|gentoo|suse|raspbian/.test(os)
  if (!isLinux) {
    return {
      state: 'unsupported_platform',
      release: null,
      availableVersion: null,
      compatible: false,
      reasons: [
        `Operating system ${input.os ?? 'unknown'} is not supported by available Linux agent releases`,
      ],
    }
  }
  const architecture = normalizeArchitecture(input.architecture)
  if (!architecture) {
    return {
      state: 'unsupported_architecture',
      release: null,
      availableVersion: null,
      compatible: false,
      reasons: [
        `Architecture ${input.architecture ?? 'unknown'} is not supported (supported: amd64, arm64)`,
      ],
    }
  }
  const candidate = latestEntry(
    input.entries,
    (entry) =>
      entry.component === 'agent' &&
      !entry.revokedAt &&
      channelAccepts(input.channel, entry.channel) &&
      entry.platforms.includes('linux') &&
      entry.architectures.includes(architecture) &&
      entry.artifacts.some((artifact) => artifact.architecture === architecture),
  )
  if (!candidate) {
    return {
      state: 'artifact_unavailable',
      release: null,
      availableVersion: null,
      compatible: false,
      reasons: [
        `No ${input.channel} agent release artifact is available for linux/${architecture}`,
      ],
    }
  }
  if (
    candidate.minimumServerVersion &&
    compareSemVer(input.installedServerVersion, candidate.minimumServerVersion) < 0
  ) {
    return {
      state: 'server_update_required',
      release: candidate,
      availableVersion: candidate.version,
      compatible: false,
      reasons: [
        `Agent ${candidate.version} requires server ${candidate.minimumServerVersion} or newer (installed ${input.installedServerVersion})`,
      ],
    }
  }
  const protocolVersion = input.protocolVersion ?? 1
  if (
    candidate.protocolRange &&
    (protocolVersion < candidate.protocolRange.minimum ||
      protocolVersion > candidate.protocolRange.maximum)
  ) {
    return {
      state: 'incompatible_protocol',
      release: candidate,
      availableVersion: candidate.version,
      compatible: false,
      reasons: [
        `Agent protocol ${protocolVersion} is outside supported range ${candidate.protocolRange.minimum}-${candidate.protocolRange.maximum}`,
      ],
    }
  }
  const relation = compareSemVer(candidate.version, input.installedVersion)
  if (relation < 0) {
    return {
      state: 'newer_version_installed',
      release: candidate,
      availableVersion: candidate.version,
      compatible: true,
      reasons: [],
    }
  }
  if (relation === 0) {
    return {
      state:
        isPrerelease(input.installedVersion) && input.channel === 'stable'
          ? 'prerelease_installed'
          : 'up_to_date',
      release: candidate,
      availableVersion: candidate.version,
      compatible: true,
      reasons: [],
    }
  }
  const availability = input.artifactAvailability(candidate, architecture)
  if (availability === 'absent') {
    return {
      state: 'artifact_unavailable',
      release: candidate,
      availableVersion: candidate.version,
      compatible: true,
      reasons: [`No artifact metadata for linux/${architecture} in release ${candidate.version}`],
    }
  }
  if (availability === 'verification_failed') {
    return {
      state: 'verification_failed',
      release: candidate,
      availableVersion: candidate.version,
      compatible: true,
      reasons: ['Cached artifact failed checksum, size or signature verification'],
    }
  }
  if (availability === 'failed') {
    return {
      state: 'artifact_not_downloaded',
      release: candidate,
      availableVersion: candidate.version,
      compatible: true,
      reasons: ['Artifact download failed and can be retried'],
    }
  }
  if (availability === 'not_downloaded') {
    return {
      state: 'artifact_not_downloaded',
      release: candidate,
      availableVersion: candidate.version,
      compatible: true,
      reasons: ['Compatible release discovered; verified artifact is not downloaded yet'],
    }
  }
  return {
    state: 'update_available',
    release: candidate,
    availableVersion: candidate.version,
    compatible: true,
    reasons: [],
  }
}

export interface DeploymentEligibilityInput {
  operatingMode: 'monitoring' | 'managed' | 'provisioning'
  provisioningEnabled: boolean
  managementEnabled: boolean
  sshConfigured: boolean
  online: boolean
  activeJobStatus: string | null
  artifactReady: boolean
  compatible: boolean
  demoMode: boolean
}

export interface DeploymentEligibility {
  eligible: boolean
  reasons: string[]
}

/**
 * Deployment eligibility is deliberately separate from software compatibility.
 * A compatible update on an offline or unmanaged machine still reports the
 * update as available, never up to date.
 */
export function resolveDeploymentEligibility(
  input: DeploymentEligibilityInput,
): DeploymentEligibility {
  const reasons: string[] = []
  if (input.operatingMode === 'monitoring') reasons.push('operating_mode_monitoring')
  if (!input.provisioningEnabled) reasons.push('provisioning_disabled')
  if (!input.managementEnabled) reasons.push('update_management_disabled')
  if (!input.compatible) reasons.push('incompatible_release')
  if (!input.artifactReady) reasons.push('verified_artifact_not_cached')
  if (!input.online) reasons.push('machine_offline')
  if (!input.managementEnabled || !input.sshConfigured) reasons.push('manual_installation_required')
  if (input.activeJobStatus) reasons.push('active_deployment_conflict')
  return { eligible: reasons.length === 0, reasons }
}

export function isUpdateAvailableState(state: UpdateAvailabilityState): boolean {
  return (
    state === 'update_available' ||
    state === 'artifact_not_downloaded' ||
    state === 'verification_failed' ||
    state === 'server_update_required'
  )
}

export function isArtifactReady(state: ArtifactAvailability): boolean {
  return state === 'ready'
}

export function summarizeVersionRelation(installed: string, available: string): number {
  try {
    return compareSemVer(available, installed)
  } catch {
    return parseSemVer(available) && parseSemVer(installed) ? 0 : 0
  }
}
