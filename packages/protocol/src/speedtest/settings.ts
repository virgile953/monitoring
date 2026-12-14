// ---------------------------------------------------------------------------

import { SPEEDTEST_MAX_EXPANDED_PORTS_DEFAULT } from './ports.ts'
import type {
  SpeedtestDirectionMode,
  SpeedtestIpVersion,
  SpeedtestMode,
  SpeedtestPortStrategy,
  SpeedtestProviderType,
  SpeedtestSelectionStrategy,
  SpeedtestTransport,
} from './vocabulary.ts'

export interface SpeedtestRetrySettings {
  onBusy: boolean
  onRefused: boolean
  onTimeout: boolean
  portStrategy: SpeedtestPortStrategy
  maxPortAttempts: number
  minRetryDelayMs: number
  maxRetryDelayMs: number
}

export interface SpeedtestSettingsDTO {
  provider: SpeedtestProviderType
  transport: SpeedtestTransport
  serverSelection: SpeedtestSelectionStrategy
  preferredServerId: string | null
  preferredRegion: string
  direction: SpeedtestDirectionMode
  downloadDurationSeconds: number
  uploadDurationSeconds: number
  warmupSeconds: number
  streams: number
  reportingIntervalMs: number
  ipVersion: SpeedtestIpVersion
  interfaceName: string | null
  connectionTimeoutMs: number
  retry: SpeedtestRetrySettings
  serverFallbackEnabled: boolean
  maxServersAttempted: number
  selectionDeadlineMs: number
  /** Manual server selection still falls back to other servers when enabled. */
  manualServerFallback: boolean
  maxDurationSeconds: number
  maxStreams: number
  maxAggregateBitrateMbps: number | null
  maxEstimatedTrafficBytes: number
  dailyTrafficBudgetBytes: number | null
  maxConcurrentTests: number
  minCooldownSeconds: number
  highBandwidthThresholdBytes: number
  maxExpandedPorts: number
  allowCustomTargets: boolean
  allowPrivateTargets: boolean
  trustedPrivateCidrs: string[]
}

/** Machine overrides are partial; every absent field inherits the global value. */
export interface SpeedtestMachineDefaultsDTO {
  machineId: string
  overrides: Partial<SpeedtestSettingsDTO>
  updatedAt: number | null
  updatedBy: string | null
}

export type SpeedtestLaunchOverrides = Partial<
  Pick<
    SpeedtestSettingsDTO,
    | 'provider'
    | 'transport'
    | 'serverSelection'
    | 'preferredServerId'
    | 'direction'
    | 'downloadDurationSeconds'
    | 'uploadDurationSeconds'
    | 'warmupSeconds'
    | 'streams'
    | 'reportingIntervalMs'
    | 'ipVersion'
    | 'interfaceName'
    | 'connectionTimeoutMs'
  >
> & {
  portExpression?: string
  port?: number
  host?: string
  mode?: SpeedtestMode
  confirmHighBandwidth?: boolean
}

export const DEFAULT_SPEEDTEST_SETTINGS: SpeedtestSettingsDTO = {
  provider: 'external-iperf3',
  transport: 'tcp',
  serverSelection: 'automatic',
  preferredServerId: null,
  preferredRegion: 'France',
  direction: 'both',
  downloadDurationSeconds: 10,
  uploadDurationSeconds: 10,
  warmupSeconds: 2,
  streams: 4,
  reportingIntervalMs: 500,
  ipVersion: 'auto',
  interfaceName: null,
  connectionTimeoutMs: 3000,
  retry: {
    onBusy: true,
    onRefused: true,
    onTimeout: true,
    portStrategy: 'randomized',
    maxPortAttempts: 10,
    minRetryDelayMs: 250,
    maxRetryDelayMs: 1000,
  },
  serverFallbackEnabled: true,
  maxServersAttempted: 3,
  selectionDeadlineMs: 45_000,
  manualServerFallback: false,
  maxDurationSeconds: 30,
  maxStreams: 16,
  maxAggregateBitrateMbps: null,
  maxEstimatedTrafficBytes: 400 * 1024 ** 3,
  dailyTrafficBudgetBytes: null,
  maxConcurrentTests: 2,
  minCooldownSeconds: 0,
  highBandwidthThresholdBytes: 50 * 1024 ** 3,
  maxExpandedPorts: SPEEDTEST_MAX_EXPANDED_PORTS_DEFAULT,
  allowCustomTargets: true,
  allowPrivateTargets: false,
  trustedPrivateCidrs: [],
}
