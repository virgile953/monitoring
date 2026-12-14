import { getServerBuildInfo } from '../../build-info.ts'
import type { AppConfig } from '../../config.ts'
import { assertExternalExecutionAllowed } from '../execution.ts'
import { SoftwareUpdateError } from '../software-updates/errors.ts'
import type { Order } from './lifecycle.ts'

export async function coordinator(config: AppConfig, order?: Order) {
  const enabled =
    getServerBuildInfo().installationMethod === 'native-linux' &&
    process.env.RACKONTE_UPDATER === 'enabled' &&
    config.databasePath === '/var/lib/rackonte/monitoring.sqlite' &&
    !config.demoMode
  if (!enabled && !order) return { mode: config.demoMode ? 'simulation' : 'manual', history: [] }
  if (!enabled)
    throw new SoftwareUpdateError('manual_required', 'Assisted installation is disabled', 409)
  assertExternalExecutionAllowed(config, 'server-update')
  try {
    const response = await fetch('http://localhost/control', {
      unix: '/run/rackonte-updater/control.sock',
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
