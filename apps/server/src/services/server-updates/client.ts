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
