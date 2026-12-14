import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const root = '/tmp/monitoring-playwright'
rmSync(root, { recursive: true, force: true })
mkdirSync(root, { recursive: true })
mkdirSync(join(root, 'data'), { recursive: true })
mkdirSync(join(root, 'artifacts'), { recursive: true })

process.env.NODE_ENV = 'development'
process.env.APP_URL = 'http://127.0.0.1:4173'
process.env.APP_PORT = '4173'
process.env.APP_BIND_HOST = '127.0.0.1'
process.env.AGENT_PORT = '4174'
process.env.AGENT_BIND_HOST = '127.0.0.1'
process.env.AGENT_PUBLIC_URL = 'http://127.0.0.1:4174'
process.env.DATABASE_PATH = join(root, 'monitoring.sqlite')
process.env.DATA_DIR = join(root, 'data')
process.env.ARTIFACTS_DIR = join(root, 'artifacts')
process.env.ADMIN_EMAIL = 'admin@example.com'
process.env.ADMIN_PASSWORD = 'correct-horse-battery'
process.env.SIMULATOR_ENABLED = 'true'
process.env.SIMULATOR_LOOP = 'true'
process.env.LOG_LEVEL = 'warn'

const { createConfig } = await import('../apps/server/src/config.ts')
const { initDatabase } = await import('../apps/server/src/database.ts')
const { createLogger } = await import('../apps/server/src/logger.ts')
const { bootstrapAdministrator, createCredentialUser } = await import(
  '../apps/server/src/auth/bootstrap.ts'
)
const config = createConfig()
const logger = createLogger(config.logLevel)
const runtime = initDatabase(config, logger)
await bootstrapAdministrator(config, runtime.db, logger)
await createCredentialUser(runtime.db, {
  name: 'Read Only Viewer',
  email: 'viewer@example.com',
  password: 'correct-horse-battery',
  role: 'viewer',
})
await createCredentialUser(runtime.db, {
  name: 'Stale Administrator',
  email: 'stale-admin@example.com',
  password: 'correct-horse-battery',
  role: 'admin',
})
runtime.close()

await import('./seed-simulator.ts')
await import('../apps/server/src/index.ts')
