import { createConfig } from './config.ts'
import { createServices } from './context.ts'
import { initDatabase } from './database.ts'
import { createLogger } from './logger.ts'
import { ProvisioningWorker } from './services/provisioning.ts'

/**
 * Isolated privileged provisioner.
 *
 * This process is the only component allowed to execute SSH. It shares the
 * SQLite database with the web application but opens no network listener and
 * reads commands exclusively from validated provisioning jobs.
 */
const config = createConfig()
const logger = createLogger(config.logLevel)

if (!config.provisioningEnabled) {
  logger.error('provisioner.disabled', {
    message: 'Set PROVISIONING_ENABLED=true before starting the provisioner',
  })
  process.exit(1)
}

const runtime = initDatabase(config, logger)
const services = createServices({ config, db: runtime.db, sqlite: runtime.sqlite, logger })
await services.releases.syncFromArtifacts()

const worker = new ProvisioningWorker(
  runtime.db,
  config,
  services.enrollment,
  services.provisioning,
  services.bus,
  logger,
)
worker.start()

logger.info('provisioner.started', {
  allowedHosts: config.provisioningAllowedHosts.length,
  keyDir: config.provisioningKeyDir,
})

let stopping = false
function shutdown(signal: string) {
  if (stopping) return
  stopping = true
  logger.info('provisioner.shutting_down', { signal })
  worker.stop()
  try {
    runtime.close()
  } catch (error) {
    logger.error('provisioner.database_close_failed', { error: String(error) })
  }
  process.exit(0)
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('uncaughtException', (error) => {
  logger.error('provisioner.uncaught_exception', { error: error.message, stack: error.stack })
})
process.on('unhandledRejection', (reason) => {
  logger.error('provisioner.unhandled_rejection', { error: String(reason) })
})
