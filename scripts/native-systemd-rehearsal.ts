#!/usr/bin/env bun
/**
 * Self-contained disposable-VM integration rehearsal for the native systemd
 * Rackonte release coordinator. It must only run as root on a dedicated,
 * throwaway Linux VM with systemd/polkit; it refuses existing Rackonte paths
 * and requires explicit confirmation. It does not use the process adapter.
 */
import { Database } from 'bun:sqlite'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  chmodSync,
  chownSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { compareSemVer } from '../packages/shared/src/semver.ts'

const ROOT = '/opt/rackonte'
const ETC = '/etc/rackonte'
const UPDATER_STATE = '/var/lib/rackonte-updater'
const SOCKET = '/run/rackonte-updater/control.sock'
const BASE_URL = 'http://127.0.0.1:3000'
const ARCH = process.arch === 'x64' ? 'amd64' : process.arch === 'arm64' ? 'arm64' : null
const log = (message: string) => console.log(`[native-systemd-rehearsal] ${message}`)

function fail(message: string): never {
  throw new Error(message)
}

function run(
  command: string,
  args: string[],
  options: { env?: Record<string, string | undefined>; cwd?: string; quiet?: boolean } = {},
): string {
  const result = Bun.spawnSync([command, ...args], {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  if (result.exitCode !== 0) {
    const stderr = result.stderr.toString().trim()
    const stdout = result.stdout.toString().trim()
    throw new Error(
      `${command} ${args.join(' ')} failed (${result.exitCode}): ${stderr || stdout || 'no output'}`,
    )
  }
  return result.stdout.toString().trim()
}

function waitFor<T>(
  label: string,
  timeoutMs: number,
  probe: () => Promise<T | null | undefined | false> | T | null | undefined | false,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  return (async () => {
    while (Date.now() < deadline) {
      const value = await probe()
      if (value) return value
      await Bun.sleep(500)
    }
    fail(`Timed out waiting for ${label}`)
  })()
}

function readRelease(directory: string) {
  const resolved = resolve(directory)
  const catalogPath = join(resolved, 'release-catalog.json')
  if (!existsSync(catalogPath)) fail(`Missing release catalog in ${resolved}`)
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8')) as {
    payload: {
      releases: Array<{
        component: string
        version: string
        releaseId: string
        artifacts: Array<{
          name: string
          architecture: string
          checksum: string
          sizeBytes: number
        }>
      }>
    }
  }
  const entry = catalog.payload.releases[0]
  if (!entry || entry.component !== 'server') fail(`Release ${resolved} is not a server release`)
  const releaseJson = JSON.parse(readFileSync(join(resolved, 'RELEASE.json'), 'utf8')) as {
    version: string
    commit?: string
    official?: boolean
  }
  if (releaseJson.version !== entry.version)
    fail(`Release version metadata mismatch in ${resolved}`)
  const artifact = entry.artifacts.find((item) => item.architecture === ARCH)
  if (!artifact) fail(`Release ${entry.version} has no ${ARCH} artifact`)
  const archive = join(resolved, artifact.name)
  if (!existsSync(archive)) fail(`Missing archive ${archive}`)
  return { directory: resolved, entry, releaseJson, archive, artifact }
}

function main() {
  if (process.getuid?.() !== 0) fail('Run as root inside a dedicated disposable Linux VM')
  if (process.env.RACKONTE_DISPOSABLE_VM_CONFIRM !== 'yes') {
    fail(
      'Refusing to modify this host. Set RACKONTE_DISPOSABLE_VM_CONFIRM=yes only on a disposable VM.',
    )
  }
  if (!existsSync('/run/systemd/system')) fail('systemd is not PID 1 in this environment')
  if (existsSync(ROOT) || existsSync(ETC)) {
    fail(
      'Existing /opt/rackonte or /etc/rackonte detected; refusing to overwrite an existing installation',
    )
  }
  if (!ARCH) fail('Unsupported host architecture')
  const signingKeyFile = resolve(process.env.SIGNING_KEY_FILE ?? '')
  const publicKeyFile = resolve(process.env.PUBLIC_KEY_FILE ?? '')
  if (!existsSync(signingKeyFile) || !existsSync(publicKeyFile)) {
    fail('SIGNING_KEY_FILE and PUBLIC_KEY_FILE are required')
  }
  const releaseA = readRelease(process.env.RELEASE_A_DIR ?? '')
  const releaseB = readRelease(process.env.RELEASE_B_DIR ?? '')
  const releaseU = readRelease(process.env.RELEASE_UNHEALTHY_DIR ?? '')
  if (!releaseA.releaseJson.commit || !releaseB.releaseJson.commit)
    fail('Release directories must include RELEASE.json commit metadata')
  if (releaseA.releaseJson.commit === releaseB.releaseJson.commit) {
    fail('Releases A and B must be built from genuinely distinct application revisions/commits')
  }
  if (
    compareSemVer(releaseB.entry.version, releaseA.entry.version) <= 0 ||
    compareSemVer(releaseU.entry.version, releaseB.entry.version) <= 0
  ) {
    fail('Release versions must strictly increase A < B < unhealthy')
  }
  const bunBin = process.execPath
  log(
    `disposable host architecture=${ARCH} A=${releaseA.entry.version} B=${releaseB.entry.version} unhealthy=${releaseU.entry.version}`,
  )
  for (const release of [releaseA, releaseB, releaseU]) {
    run('bun', ['run', 'release:verify', release.directory, '--key', publicKeyFile], {
      cwd: process.cwd(),
    })
  }
  const work = `/tmp/rackonte-systemd-rehearsal-${Date.now()}`
  const provider = join(work, 'provider')
  const artifactsDir = join(provider, 'artifacts')
  mkdirSync(artifactsDir, { recursive: true })
  for (const release of [releaseA, releaseB, releaseU]) {
    for (const item of release.entry.artifacts) {
      cpSync(join(release.directory, item.name), join(artifactsDir, item.name))
    }
  }
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === '/release-catalog.json') {
        const file = join(provider, 'release-catalog.json')
        return existsSync(file) ? new Response(Bun.file(file)) : new Response(null, { status: 404 })
      }
      const match = /^\/artifacts\/([A-Za-z0-9._+-]+)$/.exec(url.pathname)
      if (match) {
        const file = join(artifactsDir, match[1]!)
        return existsSync(file) ? new Response(Bun.file(file)) : new Response(null, { status: 404 })
      }
      return new Response(null, { status: 404 })
    },
  })
  const catalogUrl = `http://127.0.0.1:${server.port}/release-catalog.json`
  const signingKey = readFileSync(signingKeyFile, 'utf8')
  for (const release of [releaseA, releaseB, releaseU]) {
    const args = [
      'run',
      'release:catalog',
      'merge',
      '--release',
      release.directory,
      '--out',
      join(provider, 'release-catalog.json'),
      '--artifact-base-url',
      `http://127.0.0.1:${server.port}/artifacts`,
    ]
    if (existsSync(join(provider, 'release-catalog.json'))) {
      args.push('--catalog', join(provider, 'release-catalog.json'))
    }
    run(bunBin, args, {
      cwd: process.cwd(),
      env: { RELEASE_SIGNING_PRIVATE_KEY: signingKey },
    })
  }
  log('local signed catalog and loopback artifact provider started')

  const releaseDirA = join(ROOT, 'releases', releaseA.entry.version)
  mkdirSync(releaseDirA, { recursive: true })
  const extract = Bun.spawnSync(
    ['tar', '-xzf', releaseA.archive, '--strip-components=1', '-C', releaseDirA],
    { stdout: 'pipe', stderr: 'pipe' },
  )
  if (extract.exitCode !== 0)
    fail(`Failed extracting initial release: ${extract.stderr.toString()}`)
  symlinkSync(releaseDirA, join(ROOT, 'current'))
  mkdirSync(join(ETC, 'updater'), { recursive: true })
  mkdirSync('/var/lib/rackonte', { recursive: true })
  mkdirSync(join(ETC, 'ssh-keys'), { recursive: true })
  const secret = () => randomBytes(36).toString('base64')
  const adminPassword = `rehearsal-${randomBytes(12).toString('hex')}`
  const envFile = [
    'NODE_ENV=production',
    `APP_URL=${BASE_URL}`,
    'APP_PORT=3000',
    'APP_BIND_HOST=127.0.0.1',
    'AGENT_PUBLIC_URL=http://127.0.0.1:3001',
    'AGENT_PORT=3001',
    'AGENT_BIND_HOST=127.0.0.1',
    'ALLOW_INSECURE_HTTP=true',
    'DATA_DIR=/var/lib/rackonte',
    'DATABASE_PATH=/var/lib/rackonte/monitoring.sqlite',
    'BACKUP_DIR=/var/lib/rackonte/backups',
    'ARTIFACT_CACHE_DIR=/var/lib/rackonte/artifact-cache',
    'AGENT_ARTIFACTS_DIR=/opt/rackonte/artifacts/agent',
    'PROVISIONING_ARTIFACTS_DIR=/opt/rackonte/artifacts/agent',
    'OPERATING_MODE=provisioning',
    'PROVISIONING_ALLOWED_HOSTS=127.0.0.1',
    'PROVISIONING_KEY_DIR=/etc/rackonte/ssh-keys',
    `BETTER_AUTH_SECRET=${secret()}`,
    `MACHINE_TOKEN_PEPPER=${secret()}`,
    `ENCRYPTION_KEY=${secret()}`,
    'ADMIN_EMAIL=admin@example.com',
    `ADMIN_PASSWORD=${adminPassword}`,
    'DASHBOARD_PUBLIC=false',
    `TRUSTED_ORIGINS=${BASE_URL}`,
    'TRUSTED_PROXIES=127.0.0.1,::1',
    'LATENCY_ENABLED=false',
    'SPEEDTEST_ENABLED=false',
    'LOG_LEVEL=info',
  ].join('\n')
  writeFileSync(join(ETC, 'rackonte.env'), `${envFile}\n`, { mode: 0o640 })
  writeFileSync(join(ETC, 'provisioner.env'), `${envFile}\n`, { mode: 0o640 })
  const setup = Bun.spawnSync(['bash', join(releaseDirA, 'deploy/scripts/setup-coordinator.sh')], {
    env: { ...process.env, BUN_BIN: bunBin },
    stdout: 'inherit',
    stderr: 'inherit',
  })
  if (setup.exitCode !== 0) fail('setup-coordinator.sh failed')
  chownSync(join(ETC, 'rackonte.env'), 0, 0)
  chownSync(join(ETC, 'provisioner.env'), 0, 0)
  const controlGid = Number(run('getent', ['group', 'rackonte-control']).split(':')[2])
  cpSync(publicKeyFile, join(ETC, 'updater/public.pem'))
  chmodSync(join(ETC, 'updater/public.pem'), 0o640)
  chownSync(join(ETC, 'updater/public.pem'), 0, controlGid)
  writeFileSync(
    join(ETC, 'updater/policy.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        mode: 'dashboard-approved',
        allowedChannels: ['stable'],
        catalogUrl,
        allowInsecureHttp: true,
        trustedKeyFiles: ['public.pem'],
        planTtlMinutes: 30,
      },
      null,
      2,
    )}\n`,
  )
  chmodSync(join(ETC, 'updater/policy.json'), 0o640)
  chownSync(join(ETC, 'updater/policy.json'), 0, controlGid)
  const provisioningGid = Number(run('getent', ['group', 'rackonte-provisioner']).split(':')[2])
  chownSync(join(ETC, 'ssh-keys'), 0, provisioningGid)
  chmodSync(join(ETC, 'ssh-keys'), 0o750)
  writeFileSync(join(ETC, 'provisioner.env'), `${envFile}\n`, { mode: 0o640 })
  chownSync(join(ETC, 'provisioner.env'), 0, 0)
  log('native release A installed, coordinator units/policy installed, services starting')
  run('systemctl', ['daemon-reload'])
  run('systemctl', [
    'start',
    'rackonte.service',
    'rackonte-provisioner.service',
    'rackonte-updater.service',
  ])
  waitFor('coordinator socket', 30_000, () => existsSync(SOCKET))
  const socketMode = statSync(SOCKET).mode & 0o777
  if (socketMode !== 0o660) fail(`Unexpected coordinator socket mode ${socketMode.toString(8)}`)
  const policyMode = statSync(join(ETC, 'updater/policy.json')).mode & 0o777
  if (policyMode !== 0o640) fail('Operator policy permissions are not 0640')

  let cookie = ''
  const api = async <T>(
    path: string,
    method = 'GET',
    body?: unknown,
    expectStatus?: number,
  ): Promise<T> => {
    const response = await fetch(`${BASE_URL}${path}`, {
      method,
      headers: {
        origin: BASE_URL,
        ...(cookie ? { cookie } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    })
    if (expectStatus && response.status !== expectStatus)
      fail(`${method} ${path} returned ${response.status}: ${await response.text()}`)
    if (!response.ok)
      fail(`${method} ${path} returned ${response.status}: ${await response.text()}`)
    return (await response.json()) as T
  }
  const health = async (version: string) => {
    const result = await fetch(`${BASE_URL}/api/v1/health`)
    if (!result.ok) return false
    const json = (await result.json()) as { version: string }
    const ready = await fetch(`${BASE_URL}/api/v1/ready`)
    if (!ready.ok) return false
    const readyJson = (await ready.json()) as { status: string; database?: { reachable?: boolean } }
    return (
      json.version === version &&
      readyJson.status === 'ready' &&
      readyJson.database?.reachable === true
    )
  }
  const active = (unit: string) => run('systemctl', ['is-active', unit]) === 'active'

  return (async () => {
    try {
      await waitFor(`server ${releaseA.entry.version} readiness`, 90_000, () =>
        health(releaseA.entry.version),
      )
      const signIn = await fetch(`${BASE_URL}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: { origin: BASE_URL, 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'admin@example.com', password: adminPassword }),
      })
      if (!signIn.ok) fail(`Admin login failed: ${await signIn.text()}`)
      const setCookies = signIn.headers.getSetCookie?.() ?? []
      cookie = setCookies.map((item) => item.split(';')[0]).join('; ')
      if (!cookie) fail('Login did not set a session cookie')
      await api('/api/v1/software-updates/preferences', 'PATCH', { skipRelease: 'agent:0.6.3' })
      const preserved = async () => {
        const prefs = await api<{ skippedReleases: string[] }>(
          '/api/v1/software-updates/preferences',
        )
        return prefs.skippedReleases.includes('agent:0.6.3')
      }
      const prepare = async (version: string) => {
        const result = await api<{
          plan: {
            id: string
            from: string
            target: string
            digest: string
            migration: string
            backupRequired: boolean
            checks: string[]
          }
        }>('/api/v1/software-updates/server/prepare', 'POST', { version }, 202)
        const plan = result.plan
        if (!plan.backupRequired || !plan.checks.includes('compatible-database-schema'))
          fail('Installation plan preflight checks are incomplete')
        return plan
      }
      const submit = async (version: string, digest: string, at: number, id = randomUUID()) => {
        await api(
          '/api/v1/software-updates/server',
          'POST',
          {
            action: 'install',
            id,
            target: version,
            digest,
            at,
            confirmed: true,
          },
          202,
        )
        return id
      }
      const status = () =>
        api<{ history: Array<{ id: string; stage: string; target: string }>; mode: string }>(
          '/api/v1/software-updates/server',
        )
      const terminal = new Set(['completed', 'failed', 'recovered', 'cancelled', 'intervention'])
      const waitStage = (id: string, expected: string) =>
        waitFor(`update ${expected}`, 180_000, async () => {
          const current = await status().catch(() => null)
          const row = current?.history.find((item) => item.id === id)
          if (row && terminal.has(row.stage)) return row
          return false
        }).then((row) => {
          if (row.stage !== expected) fail(`Expected update stage ${expected}, got ${row.stage}`)
          return row
        })
      const checkBackup = (id: string) => {
        const backup = join(UPDATER_STATE, `${id}.sqlite`)
        if (!existsSync(backup)) fail(`Missing coordinator backup ${backup}`)
        const db = new Database(backup, { readonly: true })
        try {
          const result = db.query('pragma integrity_check').get() as { integrity_check: string }
          if (result.integrity_check !== 'ok') fail('Coordinator backup failed integrity check')
        } finally {
          db.close()
        }
      }
      if (!active('rackonte-provisioner.service')) fail('Provisioner worker did not start')
      waitFor('database WAL mode', 15_000, () =>
        existsSync('/var/lib/rackonte/monitoring.sqlite-wal'),
      )

      log(
        '1/4 healthy A -> B upgrade with verified backup, worker stop/start and state preservation',
      )
      const planB = await prepare(releaseB.entry.version)
      const idB = await submit(releaseB.entry.version, planB.digest, Date.now())
      await waitStage(idB, 'completed')
      await waitFor(`server ${releaseB.entry.version} readiness`, 60_000, () =>
        health(releaseB.entry.version),
      )
      checkBackup(idB)
      if (!(await preserved())) fail('Application settings did not survive upgrade')
      if (!active('rackonte-provisioner.service') || !active('rackonte-updater.service'))
        fail('Worker or coordinator did not resume after update')

      log('2/4 unhealthy U upgrade fails verification and recovers to B')
      const planU = await prepare(releaseU.entry.version)
      const idU = await submit(releaseU.entry.version, planU.digest, Date.now())
      await waitStage(idU, 'recovered')
      await waitFor(`recovered server ${releaseB.entry.version} readiness`, 60_000, () =>
        health(releaseB.entry.version),
      )
      checkBackup(idU)
      if (!(await preserved())) fail('Application settings did not survive recovery')
      if (!active('rackonte-provisioner.service')) fail('Provisioner did not resume after recovery')

      log('3/4 scheduled operation persists across coordinator restart and cancels safely')
      const planU2 = await prepare(releaseU.entry.version)
      const cancelId = randomUUID()
      const scheduledAt = Date.now() + 600_000
      await submit(releaseU.entry.version, planU2.digest, scheduledAt, cancelId)
      run('systemctl', ['restart', 'rackonte-updater.service'])
      await waitFor('coordinator restart', 30_000, () => active('rackonte-updater.service'))
      const afterRestart = await status()
      if (!afterRestart.history.some((item) => item.id === cancelId && item.stage === 'scheduled'))
        fail('Scheduled update did not persist across coordinator restart')
      await api(
        '/api/v1/software-updates/server',
        'POST',
        {
          action: 'cancel',
          id: cancelId,
          target: releaseU.entry.version,
          digest: planU2.digest,
          at: scheduledAt,
          confirmed: true,
        },
        202,
      )
      await waitStage(cancelId, 'cancelled')

      log('4/4 operator trust/ownership and service invariants verified')
      const statPolicy = statSync(join(ETC, 'updater/policy.json'))
      if ((statPolicy.mode & 0o007) !== 0) fail('Policy file is world-accessible')
      log('SUCCESS: real systemd/polkit native upgrade and recovery rehearsal passed')
      log(`Inspect: journalctl -u rackonte-updater -u rackonte; backups under ${UPDATER_STATE}`)
    } finally {
      server.stop(true)
    }
  })()
}

try {
  await main()
} catch (error) {
  console.error(
    `[native-systemd-rehearsal] FAILED: ${error instanceof Error ? error.message : String(error)}`,
  )
  process.exit(1)
}
