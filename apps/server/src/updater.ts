import { chmodSync } from 'node:fs'
import { z } from 'zod'
import { Lifecycle, request } from './services/server-updates/lifecycle.ts'
import { nativeAdapter } from './services/server-updates/native.ts'

if (process.env.RACKONTE_UPDATER !== 'enabled' || process.env.DEMO_MODE === 'true')
  throw Error('Updater disabled')
process.umask(0o077)
const state = '/var/lib/rackonte-updater'
const socket = '/run/rackonte-updater/control.sock'
const manager = new Lifecycle(
  `${state}/history.db`,
  nativeAdapter(
    '/opt/rackonte',
    state,
    '/var/lib/rackonte/monitoring.sqlite',
    '/etc/rackonte/updater',
    async (action) => {
      const child = Bun.spawn(['/usr/bin/systemctl', action, 'rackonte.service'], {
        timeout: 60000,
      })
      if ((await child.exited) !== 0) throw Error('Service control failed')
    },
    async (version) => {
      const read = async (route: string) => {
        const response = await fetch(`http://127.0.0.1:3000/api/v1/${route}`, {
          redirect: 'error',
          signal: AbortSignal.timeout(1500),
        })
        if (!response.ok) throw Error()
        return (await response.json()) as {
          version: string
          status: string
          protocolVersion: number
          database?: { reachable: boolean }
        }
      }
      for (let i = 0; i < 30; i++) {
        try {
          const [health, ready] = await Promise.all([read('health'), read('ready')])
          if (
            health.version === version &&
            health.protocolVersion === 1 &&
            ready.status === 'ready' &&
            ready.database?.reachable
          )
            return
        } catch {}
        await Bun.sleep(1000)
      }
      throw Error('Readiness failed')
    },
  ),
)
const order = request.extend({ actor: z.string().min(1).max(128) })
Bun.serve({
  unix: socket,
  maxRequestBodySize: 2048,
  async fetch(req) {
    if (req.method === 'GET') return Response.json(manager.status())
    if (req.method !== 'POST') return new Response(null, { status: 405 })
    try {
      manager.submit(order.parse(await req.json()))
      return Response.json({ accepted: true })
    } catch {
      return new Response(null, { status: 409 })
    }
  },
})
chmodSync(socket, 0o660)
setInterval(() => void manager.tick(), 2000)
