import { createHash } from 'node:crypto'
import { type AppDatabase, notificationDestinations, notificationJobs } from '@monitoring/database'
import { inArray } from 'drizzle-orm'
import { z } from 'zod'
import type { AppConfig } from '../../config.ts'
import { coordinator } from './client.ts'

const observation = z.object({
  events: z
    .array(
      z.object({
        id: z.string().uuid(),
        target: z.string().regex(/^\d+\.\d+\.\d+$/),
        stage: z.enum([
          'scheduled',
          'preparing',
          'completed',
          'failed',
          'recovering',
          'recovered',
          'intervention',
        ]),
        at: z.number(),
      }),
    )
    .max(100),
})
export async function reconcileNotifications(
  db: AppDatabase,
  config: AppConfig,
  available: string | null,
  read: (config: AppConfig) => Promise<unknown> = coordinator,
  availableAgents: string[] = [],
) {
  const ids = config.updateNotificationDestinations
  if (config.demoMode || !ids?.length) return
  const destinations = db
    .select()
    .from(notificationDestinations)
    .where(inArray(notificationDestinations.id, ids))
    .all()
    .filter((d) => d.enabled)
  if (!destinations.length) return
  const now = Date.now()
  const queue = (event: string, key: string, version: string) => {
    if (!config.updateNotificationEvents?.includes(event)) return
    for (const d of destinations) {
      const id = createHash('sha256')
        .update(JSON.stringify(['server-update', d.id, event, key]))
        .digest('hex')
      db.insert(notificationJobs)
        .values({
          id,
          destinationId: d.id,
          event: 'server-update',
          payload: { product: 'Rackonte', component: 'server', event, version },
          createdAt: now,
          nextAttemptAt: now,
        })
        .onConflictDoNothing()
        .run()
    }
  }
  if (available) queue('available', available, available)
  for (const version of availableAgents) queue('agent-available', `agent:${version}`, version)
  const status = observation.safeParse(await read(config))
  if (status.success)
    for (const e of status.data.events) {
      if (e.stage === 'scheduled') {
        if (e.at > now && e.at <= now + 3600000) queue('approaching', e.id, e.target)
      } else if (e.at >= now - 86400000) queue(e.stage, e.id, e.target)
    }
}
