import type { machines } from '@monitoring/database'
import type { SpeedtestSettingsDTO, SpeedtestTargetKind } from '@monitoring/protocol'
import type { AppConfig } from '../../config.ts'
import { SpeedtestError } from '../speedtest-errors.ts'
import type { SpeedtestSettingsService } from '../speedtest-settings.ts'
import {
  assertCandidatesHavePorts,
  filterCandidatesForPorts,
  httpEstimate,
  iperf3Timeout,
  launchOverrides,
  type ResolvedTarget,
  type SpeedtestStartOptions,
  snapshotFor,
} from './payload.ts'

export interface TargetDeps {
  config: AppConfig
  settings: SpeedtestSettingsService
}

export function resolveTarget(
  deps: TargetDeps,
  machine: typeof machines.$inferSelect,
  input: SpeedtestStartOptions,
  enforceLimits = true,
): ResolvedTarget {
  if (input.mode !== undefined && input.mode !== 'iperf3' && input.mode !== 'http') {
    throw new SpeedtestError('invalid_mode', 'Speedtest mode must be "iperf3" or "http"', 422)
  }
  if (
    input.durationSeconds !== undefined &&
    (!Number.isInteger(input.durationSeconds) ||
      input.durationSeconds < 3 ||
      input.durationSeconds > 30)
  ) {
    throw new SpeedtestError(
      'invalid_duration',
      'Test duration must be a whole number between 3 and 30 seconds',
      422,
    )
  }
  const launch = launchOverrides(input)
  const effective = deps.settings.effective(machine.id, launch)
  const settings = effective.settings
  if (effective.provider === 'internal-http' || input.mode === 'http') {
    const http = resolveHttpTarget(deps.config)
    const httpSettings: SpeedtestSettingsDTO = {
      ...settings,
      downloadDurationSeconds: Math.ceil(deps.config.speedtestDownloadDurationMs / 1000),
      uploadDurationSeconds: Math.ceil(deps.config.speedtestUploadDurationMs / 1000),
      warmupSeconds: 0,
    }
    const httpEffective = { ...effective, settings: httpSettings }
    // HTTP estimates are capped by the byte limits of the transfer endpoints.
    const estimate = httpEstimate(deps.config)
    if (enforceLimits) {
      deps.settings.assertStartAllowed({
        machineId: machine.id,
        settings: httpSettings,
        estimate,
        confirmHighBandwidth: effective.confirmHighBandwidth,
      })
    }
    return {
      mode: 'http',
      provider: 'internal-http',
      targetKind: http.targetKind,
      effective: httpEffective,
      settings: httpSettings,
      candidates: [],
      primary: null,
      host: http.host,
      port: http.port,
      portExpression: null,
      durationSeconds: Math.max(
        httpSettings.downloadDurationSeconds,
        httpSettings.uploadDurationSeconds,
      ),
      timeoutMs: deps.config.speedtestTimeoutMs,
      estimate,
      snapshot: snapshotFor(httpEffective, [], null, estimate),
      base: http.base,
    }
  }

  let candidates = deps.settings.candidates(machine.id, effective)
  if (effective.portExpression && effective.provider !== 'custom') {
    candidates = filterCandidatesForPorts(
      candidates,
      effective.portExpression,
      settings.maxExpandedPorts,
    )
  }
  const primary = candidates[0] ?? null
  if (!primary) {
    throw new SpeedtestError('no_eligible_server', 'No speedtest server is available', 422)
  }
  assertCandidatesHavePorts(candidates)
  const estimate = deps.settings.estimateTraffic(machine.id, effective, candidates)
  if (enforceLimits) {
    deps.settings.assertStartAllowed({
      machineId: machine.id,
      settings,
      estimate,
      confirmHighBandwidth: effective.confirmHighBandwidth,
    })
  }
  const durationSeconds = Math.max(settings.downloadDurationSeconds, settings.uploadDurationSeconds)
  const timeoutMs = iperf3Timeout(deps.config, settings)
  return {
    mode: 'iperf3',
    provider: effective.provider === 'custom' ? 'external-iperf3' : effective.provider,
    targetKind: effective.provider === 'custom' ? 'custom' : 'external-iperf3',
    effective,
    settings,
    candidates,
    primary,
    host: primary.host,
    port: primary.ports[0] as number,
    portExpression: effective.portExpression,
    durationSeconds,
    timeoutMs,
    estimate,
    snapshot: snapshotFor(effective, candidates, primary, estimate),
  }
}

function resolveHttpTarget(config: AppConfig): {
  host: string
  port: number
  targetKind: SpeedtestTargetKind
  base: string
} {
  const base = transferBase(config)
  const parsed = new URL(base)
  const baseHost = parsed.host
  const knownHosts = new Set(
    [config.appUrl, config.agentPublicUrl]
      .map((value) => {
        try {
          return new URL(value).host
        } catch {
          return ''
        }
      })
      .filter(Boolean),
  )
  const monitoringServer = knownHosts.has(baseHost)
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80
  return {
    host: parsed.hostname,
    port,
    targetKind: monitoringServer ? 'monitoring-server' : 'custom',
    base,
  }
}

function transferBase(config: AppConfig): string {
  const base = config.speedtestBaseUrl.replace(/\/+$/, '')
  try {
    const parsed = new URL(base)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('protocol')
    return base
  } catch {
    throw new SpeedtestError(
      'invalid_target',
      'SPEEDTEST_BASE_URL must be an absolute http(s) URL',
      500,
    )
  }
}
