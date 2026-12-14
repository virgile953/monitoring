#!/usr/bin/env bun
/**
 * Docker runtime smoke test.
 *
 * Builds (or reuses) the production image, then exercises the real container:
 * fresh volume, bootstrap, health/readiness, dashboard, login, persistence
 * across restart and container recreation, graceful shutdown and disabled
 * optional provisioning. Everything runs on loopback with generated test
 * secrets. Temporary containers, volumes and the smoke image are removed.
 */
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'

const args = process.argv.slice(2)
const skipBuild = args.includes('--skip-build')
const keep = args.includes('--keep')
const imageArg = args.find((value) => value.startsWith('--image='))
const image = imageArg?.slice('--image='.length) ?? `monitoring:smoke-${process.pid}`
const suffix = `${Date.now().toString(36)}-${process.pid}`
const container = `monitoring-smoke-${suffix}`
const volume = `monitoring-smoke-${suffix}`
const adminEmail = `admin-${suffix}@example.invalid`
const adminPassword = `smoke-${randomBytes(18).toString('base64url')}`
const secret = () => randomBytes(48).toString('base64url')
const env = {
  NODE_ENV: 'production',
  ALLOW_INSECURE_HTTP: 'true',
  DASHBOARD_PUBLIC: 'false',
  APP_BIND_HOST: '0.0.0.0',
  AGENT_BIND_HOST: '0.0.0.0',
  APP_URL: 'http://127.0.0.1:3000',
  AGENT_PUBLIC_URL: 'http://127.0.0.1:3001',
  LOG_LEVEL: 'info',
  ADMIN_EMAIL: adminEmail,
  ADMIN_PASSWORD: adminPassword,
  BETTER_AUTH_SECRET: secret(),
  MACHINE_TOKEN_PEPPER: secret(),
  ENCRYPTION_KEY: secret(),
  PROVISIONING_ENABLED: 'false',
  SIMULATOR_ENABLED: 'false',
  SPEEDTEST_ENABLED: 'false',
  LATENCY_ENABLED: 'false',
}

let workDir = ''

function run(command: string[], options: { allowFailure?: boolean } = {}): string {
  const result = Bun.spawnSync(command, {
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, ...env },
  })
  if (result.exitCode !== 0 && !options.allowFailure) {
    throw new Error(
      `${command.join(' ')} failed (${result.exitCode})\n${result.stderr.toString()}\n${result.stdout.toString()}`,
    )
  }
  return `${result.stdout.toString()}${result.stderr.toString()}`
}

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

async function waitFor(
  description: string,
  check: () => Promise<boolean>,
  timeoutMs = 90_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let lastError = ''
  while (Date.now() < deadline) {
    try {
      if (await check()) return
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
    }
    await Bun.sleep(500)
  }
  throw new Error(`Timed out waiting for ${description}${lastError ? `: ${lastError}` : ''}`)
}

async function request(base: string, pathname: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${base}${pathname}`, {
    ...init,
    headers: {
      origin: base,
      ...(init.headers ?? {}),
    },
  })
}

async function login(base: string): Promise<string> {
  const response = await request(base, '/api/auth/sign-in/email', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: adminEmail, password: adminPassword }),
  })
  if (!response.ok) {
    throw new Error(`login failed: ${response.status} ${await response.text()}`)
  }
  const cookies = response.headers.getSetCookie?.() ?? []
  const cookie = cookies
    .map((value) => value.split(';')[0])
    .filter(Boolean)
    .join('; ')
  if (!cookie) throw new Error('login did not set a session cookie')
  const me = await request(base, '/api/v1/auth/me', { headers: { cookie } })
  if (!me.ok) throw new Error(`session lookup failed: ${me.status} ${await me.text()}`)
  const session = (await me.json()) as { user?: { role?: string } }
  if (session.user?.role !== 'admin') throw new Error('bootstrap user is not an administrator')
  return cookie
}

async function waitHealthy(base: string, port: number): Promise<void> {
  await waitFor('container health', async () => {
    const result = Bun.spawnSync(
      [
        'docker',
        'inspect',
        '--format',
        '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}',
        container,
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    )
    if (result.exitCode !== 0) return false
    const state = result.stdout.toString().trim()
    if (state === 'unhealthy' || state === 'exited') {
      throw new Error(
        `container is ${state}:\n${run(['docker', 'logs', container], { allowFailure: true })}`,
      )
    }
    return state === 'healthy' || state === 'running'
  })
  await waitFor('HTTP health', async () => (await fetch(`${base}/api/v1/health`)).ok)
  try {
    await waitFor('readiness', async () => {
      const response = await fetch(`${base}/api/v1/ready`)
      return response.ok && ((await response.json()) as { status?: string }).status === 'ready'
    })
  } catch (error) {
    const hint = port === 0 ? '' : ` on port ${port}`
    throw new Error(`${error instanceof Error ? error.message : String(error)}${hint}`)
  }
}

function startContainer(port: number): void {
  run([
    'docker',
    'run',
    '-d',
    '--name',
    container,
    '--init',
    '--label',
    'monitoring.smoke=true',
    '-p',
    `127.0.0.1:${port}:3000`,
    '-v',
    `${volume}:/var/lib/monitoring`,
    ...Object.entries(env).flatMap(([key, value]) => ['-e', `${key}=${value}`]),
    image,
  ])
}

function stopContainer(): void {
  run(['docker', 'stop', '--time', '30', container], { allowFailure: true })
  const exit = run(['docker', 'inspect', '--format', '{{.State.ExitCode}}', container], {
    allowFailure: true,
  }).trim()
  if (exit !== '0') throw new Error(`container did not exit cleanly (exit ${exit})`)
  const logs = run(['docker', 'logs', container], { allowFailure: true })
  if (!logs.includes('server.stopped')) throw new Error('graceful shutdown was not logged')
  run(['docker', 'rm', '-f', container], { allowFailure: true })
}

try {
  workDir = mkdtempSync(path.join(tmpdir(), 'monitoring-docker-smoke-'))
  console.log(`image: ${image}`)
  if (skipBuild) {
    const inspect = Bun.spawnSync(['docker', 'image', 'inspect', image], {
      stdout: 'pipe',
      stderr: 'pipe',
    })
    if (inspect.exitCode !== 0)
      throw new Error(`image ${image} does not exist; rerun without --skip-build`)
  } else {
    run([
      'docker',
      'build',
      ...(process.env.DOCKER_SMOKE_NO_CACHE === '1' ? ['--no-cache'] : []),
      '-f',
      'deploy/docker/Dockerfile',
      '-t',
      image,
      '.',
    ])
  }

  run(['docker', 'volume', 'create', volume])
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  env.APP_URL = base
  startContainer(port)
  await waitHealthy(base, port)
  console.log('health, readiness and startup: ok')

  const dashboard = await request(base, '/')
  const dashboardBody = await dashboard.text()
  if (!dashboard.ok || !/text\/html/.test(dashboard.headers.get('content-type') ?? '')) {
    throw new Error(`dashboard is not served (${dashboard.status})`)
  }
  if (!dashboardBody.includes('<div id="root"')) throw new Error('dashboard HTML is incomplete')
  console.log('dashboard: ok')

  let cookie = await login(base)
  const created = await request(base, '/api/v1/notifications', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({
      name: 'smoke destination',
      type: 'webhook',
      enabled: false,
      config: { url: 'http://127.0.0.1:9/unreachable' },
    }),
  })
  if (!created.ok)
    throw new Error(`destination create failed: ${created.status} ${await created.text()}`)
  const destination = (await created.json()) as { id?: string }
  if (!destination.id) throw new Error('destination create returned no id')
  console.log('authentication and persistence write: ok')

  const options = await request(base, '/api/v1/provisioning/options', { headers: { cookie } })
  if (!options.ok) throw new Error(`provisioning options failed: ${options.status}`)
  if (((await options.json()) as { enabled?: boolean }).enabled !== false) {
    throw new Error('provisioning unexpectedly enabled in the smoke container')
  }
  console.log('optional provisioning disabled: ok')

  stopContainer()
  startContainer(port)
  await waitHealthy(base, port)
  cookie = await login(base)
  const destinations = (await (
    await request(base, '/api/v1/notifications', { headers: { cookie } })
  ).json()) as Array<{ id?: string }>
  if (!destinations.some((row) => row.id === destination.id)) {
    throw new Error('data did not survive a container restart')
  }
  console.log('graceful restart and data persistence: ok')

  stopContainer()
  startContainer(port)
  await waitHealthy(base, port)
  cookie = await login(base)
  const afterRecreate = (await (
    await request(base, '/api/v1/notifications', { headers: { cookie } })
  ).json()) as Array<{ id?: string }>
  if (!afterRecreate.some((row) => row.id === destination.id)) {
    throw new Error('data did not survive container recreation')
  }
  const health = await request(base, '/api/v1/health')
  const ready = await request(base, '/api/v1/ready')
  if (!health.ok || !ready.ok) throw new Error('health or readiness failed after recreation')
  console.log('container recreation with the same volume: ok')
  console.log('docker runtime smoke test passed')
} catch (error) {
  const logs = run(['docker', 'logs', container], { allowFailure: true })
  if (logs.trim()) console.error(`\n--- container logs ---\n${logs}`)
  throw error
} finally {
  if (!keep) {
    run(['docker', 'rm', '-f', container], { allowFailure: true })
    run(['docker', 'volume', 'rm', '-f', volume], { allowFailure: true })
    if (!skipBuild) run(['docker', 'image', 'rm', '-f', image], { allowFailure: true })
    if (workDir) rmSync(workDir, { recursive: true, force: true })
  } else {
    console.log(`kept container ${container}, volume ${volume}, image ${image}`)
  }
}
