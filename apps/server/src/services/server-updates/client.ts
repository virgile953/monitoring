import { getServerBuildInfo } from '../../build-info.ts'
import type { AppConfig } from '../../config.ts'
import { assertExternalExecutionAllowed } from '../execution.ts'
import { SoftwareUpdateError } from '../software-updates/errors.ts'
import type { Order } from './lifecycle.ts'

const DISABLED_VALUES = new Set(['disabled', 'manual', 'false', 'off'])

export async function coordinator(config: AppConfig, order?: Order) {
  const databasePath =
    process.env.RACKONTE_DATABASE_PATH?.trim() || '/var/lib/rackonte/monitoring.sqlite'
  const socket = process.env.RACKONTE_UPDATER_SOCKET?.trim() || '/run/rackonte-updater/control.sock'
  const explicitMode = process.env.RACKONTE_UPDATER?.trim().toLowerCase()
  // The native Rackonte layout includes the coordinator by default. Operators
  // can explicitly return to manual guidance with RACKONTE_UPDATER=disabled.
  const enabled =
    getServerBuildInfo().installationMethod === 'native-linux' &&
    config.databasePath === databasePath &&
    !config.demoMode &&
    !(explicitMode && DISABLED_VALUES.has(explicitMode))
  if (!enabled && !order) return { mode: config.demoMode ? 'simulation' : 'manual', history: [] }
  if (!enabled)
    throw new SoftwareUpdateError(
      'manual_required',
      'The native update coordinator is disabled for this installation',
      409,
    )
  assertExternalExecutionAllowed(config, 'server-update')
  try {
    const response = await fetch('http://localhost/control', {
      unix: socket,
      method: order ? 'POST' : 'GET',
      body: order ? JSON.stringify(order) : undefined,
      signal: AbortSignal.timeout(6000),
      redirect: 'error',
    })
    if (!response.ok)
      throw new SoftwareUpdateError(
        'update_conflict',
        'Refresh the update plan and check active operations.',
        409,
      )
    return { ...((await response.json()) as object), mode: 'native' }
  } catch (error) {
    if (error instanceof SoftwareUpdateError) throw error
    if (order)
      throw new SoftwareUpdateError(
        'coordinator_unavailable',
        'Check coordinator history before retrying.',
        502,
      )
    return { mode: 'unreachable', history: [] }
  }
}

export async function prepareServerUpdate(
  config: AppConfig,
  input: {
    releaseId?: string
    version: string
    digest: string
    architecture: 'amd64' | 'arm64'
    actor: string
  },
) {
  const databasePath =
    process.env.RACKONTE_DATABASE_PATH?.trim() || '/var/lib/rackonte/monitoring.sqlite'
  const socket = process.env.RACKONTE_UPDATER_SOCKET?.trim() || '/run/rackonte-updater/control.sock'
  const explicitMode = process.env.RACKONTE_UPDATER?.trim().toLowerCase()
  const enabled =
    getServerBuildInfo().installationMethod === 'native-linux' &&
    config.databasePath === databasePath &&
    !config.demoMode &&
    !(explicitMode && DISABLED_VALUES.has(explicitMode))
  if (!enabled)
    throw new SoftwareUpdateError(
      'manual_required',
      'Coordinator-managed staging is only available on supported native Linux installations',
      409,
    )
  assertExternalExecutionAllowed(config, 'server-update')
  try {
    const response = await fetch('http://localhost/control', {
      unix: socket,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        operation: 'prepare',
        releaseId: input.releaseId,
        version: input.version,
        digest: input.digest,
        architecture: input.architecture,
        actor: input.actor,
      }),
      signal: AbortSignal.timeout(150_000),
      redirect: 'error',
    })
    const payload = (await response.json().catch(() => ({}))) as {
      plan?: unknown
      error?: string
    }
    if (!response.ok) {
      throw new SoftwareUpdateError(
        response.status === 409 ? 'prepare_rejected' : 'update_conflict',
        payload.error ??
          'The coordinator could not independently prepare this release. Check policy, signature, compatibility and active operations.',
        409,
      )
    }
    return payload.plan
  } catch (error) {
    if (error instanceof SoftwareUpdateError) throw error
    throw new SoftwareUpdateError(
      'coordinator_unavailable',
      'The native update coordinator is unavailable. Check its service and socket permissions.',
      502,
    )
  }
}
