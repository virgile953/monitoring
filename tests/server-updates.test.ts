import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Lifecycle, type Order } from '../apps/server/src/services/server-updates/lifecycle.ts'

for (const outcome of ['completed', 'recovered', 'intervention', 'cancelled', 'failed']) {
  test(`durable native update ${outcome}`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rackonte-'))
    const path = join(dir, 'journal.db')
    const plan = { target: '0.1.2', from: '0.1.1', digest: 'a'.repeat(64), migration: '0011' }
    const order: Order = {
      action: 'install',
      id: crypto.randomUUID(),
      actor: 'admin',
      target: plan.target,
      digest: plan.digest,
      at: Date.now(),
      confirmed: true,
    }
    const calls: string[] = []
    const adapter = {
      inspect: () => plan,
      prepare() {
        if (outcome === 'failed') throw Error()
      },
      async stop() {},
      backup() {
        calls.push('backup')
      },
      activate(v: string) {
        calls.push(v)
      },
      async start(v: string) {
        if (v === plan.target && outcome !== 'completed') throw Error()
      },
      compatible: () => outcome !== 'intervention',
    }
    let manager = new Lifecycle(path, adapter)
    try {
      manager.submit(order)
      manager.submit(order)
      expect(() => manager.submit({ ...order, id: crypto.randomUUID() })).toThrow()
      manager.close()
      manager = new Lifecycle(path, adapter)
      if (outcome === 'cancelled') manager.submit({ ...order, action: 'cancel' })
      await Promise.all([manager.tick(), manager.tick()])
      expect(manager.status().history).toMatchObject([{ stage: outcome }])
      expect(calls).toEqual(
        outcome === 'failed' || outcome === 'cancelled'
          ? []
          : outcome === 'recovered'
            ? ['backup', plan.target, plan.from]
            : ['backup', plan.target],
      )
    } finally {
      manager.close()
      rmSync(dir, { recursive: true })
    }
  })
}

test('notification observations are deduplicated and demo never consults the coordinator', async () => {
  const { createTestContext } = await import('./helpers.ts')
  const { notificationDestinations, notificationJobs } = await import(
    '../packages/database/src/index.ts'
  )
  const { reconcileNotifications } = await import(
    '../apps/server/src/services/server-updates/notifications.ts'
  )
  const ctx = createTestContext()
  try {
    const { db, config } = ctx.services
    db.insert(notificationDestinations)
      .values({ id: 'fake', type: 'webhook', name: 'test', configEncrypted: 'unused' })
      .run()
    const id = crypto.randomUUID()
    const read = async () => ({
      events: [{ id, target: '0.1.2', stage: 'recovered', at: Date.now() }],
    })
    const opts = {
      ...config,
      updateNotificationDestinations: ['fake'],
      updateNotificationEvents: ['available', 'recovered'],
    }
    await reconcileNotifications(db, { ...opts, demoMode: true }, '0.1.2', async () => {
      throw Error('demo contacted coordinator')
    })
    expect(db.select().from(notificationJobs).all()).toHaveLength(0)
    for (let i = 0; i < 2; i++)
      await reconcileNotifications(db, { ...opts, demoMode: false }, '0.1.2', read)
    expect(db.select().from(notificationJobs).all()).toHaveLength(2)
  } finally {
    ctx.close()
  }
})

test('native Rackonte layout defaults to the coordinator and can opt out', async () => {
  const { coordinator } = await import('../apps/server/src/services/server-updates/client.ts')
  const { createConfig } = await import('../apps/server/src/config.ts')
  const dir = mkdtempSync(join(tmpdir(), 'rackonte-client-'))
  const config = createConfig({
    env: 'test',
    isProduction: false,
    databasePath: '/var/lib/rackonte/monitoring.sqlite',
    dataDir: dir,
    backupsDir: join(dir, 'backups'),
    artifactsDir: join(dir, 'artifacts'),
    artifactCacheDir: join(dir, 'cache'),
    staticDir: dir,
  })
  const previousInstallation = process.env.INSTALLATION_METHOD
  const previousUpdater = process.env.RACKONTE_UPDATER
  const previousSocket = process.env.RACKONTE_UPDATER_SOCKET
  try {
    process.env.INSTALLATION_METHOD = 'native-linux'
    process.env.RACKONTE_UPDATER_SOCKET = join(dir, 'missing.sock')
    delete process.env.RACKONTE_UPDATER
    expect((await coordinator(config)).mode).toBe('unreachable')
    process.env.RACKONTE_UPDATER = 'disabled'
    expect((await coordinator(config)).mode).toBe('manual')
  } finally {
    if (previousInstallation === undefined) delete process.env.INSTALLATION_METHOD
    else process.env.INSTALLATION_METHOD = previousInstallation
    if (previousUpdater === undefined) delete process.env.RACKONTE_UPDATER
    else process.env.RACKONTE_UPDATER = previousUpdater
    if (previousSocket === undefined) delete process.env.RACKONTE_UPDATER_SOCKET
    else process.env.RACKONTE_UPDATER_SOCKET = previousSocket
    rmSync(dir, { recursive: true, force: true })
  }
})
