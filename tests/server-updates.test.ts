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
