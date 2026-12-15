import type { RackyStatus } from './racky.types'

export type RackyConnectionState = 'connected' | 'connecting' | 'disconnected'

export interface RackyHealthSnapshot {
  total: number
  online: number
  degraded: number
  unreachable: number
  maintenance: number
  disabled: number
  pending: number
  expectedOffline: number
  unexpectedOffline: number
  activeIncidents: number
  criticalIncidents: number
  warningIncidents: number
}

export interface ResolveRackyStatusInput {
  connection: RackyConnectionState
  loading?: boolean
  hasData: boolean
  stale?: boolean
  error?: boolean
  snapshot?: RackyHealthSnapshot
  checking?: boolean
  updating?: boolean
}

/**
 * Pure presentation resolver. It does not evaluate monitoring thresholds,
 * alerts or incidents; it only translates authoritative server summaries and
 * connection/query state into a mascot expression.
 */
export function resolveRackyStatus(input: ResolveRackyStatusInput): RackyStatus {
  if (input.loading && !input.hasData) return 'checking'
  if (input.connection === 'disconnected') return 'disconnected'
  if (input.error && !input.hasData) return 'disconnected'
  if (!input.hasData || !input.snapshot) {
    return input.connection === 'connecting' || input.loading ? 'checking' : 'idle'
  }
  if (input.stale) return 'idle'
  const snapshot = input.snapshot
  if (snapshot.total === 0) return 'empty'
  if (snapshot.criticalIncidents > 0) return 'incident'
  if (
    snapshot.warningIncidents > 0 ||
    snapshot.degraded > 0 ||
    snapshot.unreachable > 0 ||
    snapshot.unexpectedOffline > 0
  ) {
    return 'degraded'
  }
  if (input.updating) return 'updating'
  if (input.checking) return 'checking'
  const monitoredMachines =
    snapshot.total - snapshot.disabled - snapshot.pending - snapshot.expectedOffline
  if (
    snapshot.maintenance > 0 &&
    monitoredMachines > 0 &&
    snapshot.online === 0 &&
    snapshot.maintenance >= monitoredMachines
  ) {
    return 'maintenance'
  }
  if (
    snapshot.online > 0 &&
    snapshot.degraded === 0 &&
    snapshot.unreachable === 0 &&
    snapshot.unexpectedOffline === 0 &&
    snapshot.activeIncidents === 0
  ) {
    return 'healthy'
  }
  return 'idle'
}
