import { machines } from '@monitoring/database'
import { PROTOCOL_VERSION } from '@monitoring/shared'
import { sql } from 'drizzle-orm'
import type { Hono } from 'hono'
import type { AppEnv } from '../../auth/types.ts'
import { getServerBuildInfo } from '../../build-info.ts'
import type { AppDependencies } from '../../http/types.ts'

export function registerHealthRoutes(app: Hono<AppEnv>, deps: AppDependencies): void {
  const { services } = deps

  app.get('/api/v1/health', (c) =>
    c.json({
      status: 'ok',
      version: getServerBuildInfo().version,
      protocolVersion: PROTOCOL_VERSION,
      time: Date.now(),
    }),
  )

  app.get('/api/v1/ready', (c) => {
    try {
      const row = services.db.select({ count: sql<number>`count(*)` }).from(machines).get()
      const storage = services.retention.storageStats()
      return c.json({
        status: 'ready',
        protocolVersion: PROTOCOL_VERSION,
        database: { reachable: true, machines: row?.count ?? 0, ...storage },
        time: Date.now(),
      })
    } catch (error) {
      return c.json({ status: 'not_ready', error: String(error) }, 503)
    }
  })
}
