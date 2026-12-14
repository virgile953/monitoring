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
process.env.DEMO_MODE = 'true'
process.env.SIMULATOR_ENABLED = 'true'
process.env.SIMULATOR_LOOP = 'true'
process.env.LOG_LEVEL = 'warn'

await import('./seed-simulator.ts')
await import('../apps/server/src/index.ts')
