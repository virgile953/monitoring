#!/usr/bin/env bun
const processes = [
  Bun.spawn(['bun', 'run', 'apps/server/src/index.ts'], {
    stdout: 'inherit',
    stderr: 'inherit',
    env: Bun.env,
  }),
  Bun.spawn(['bun', 'run', '--cwd', 'apps/web', 'vite'], {
    stdout: 'inherit',
    stderr: 'inherit',
    env: Bun.env,
  }),
]
const operatingMode = Bun.env.OPERATING_MODE
const needsProvisioner =
  operatingMode === 'managed' ||
  operatingMode === 'provisioning' ||
  (!operatingMode && Bun.env.PROVISIONING_ENABLED === 'true')
if (needsProvisioner) {
  processes.push(
    Bun.spawn(['bun', 'run', 'apps/server/src/provisioner.ts'], {
      stdout: 'inherit',
      stderr: 'inherit',
      env: Bun.env,
    }),
  )
}

console.log('monitoring dev: API http://127.0.0.1:3000 · web http://127.0.0.1:5173')

let stopping = false
function stop(signal: NodeJS.Signals) {
  if (stopping) return
  stopping = true
  for (const child of processes) child.kill(signal)
}

process.on('SIGINT', () => stop('SIGINT'))
process.on('SIGTERM', () => stop('SIGTERM'))

const result = await Promise.race(processes.map((child) => child.exited))
stop('SIGTERM')
await Promise.allSettled(processes.map((child) => child.exited))
process.exit(result === 0 ? 0 : 1)
