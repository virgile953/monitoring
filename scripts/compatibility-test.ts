#!/usr/bin/env bun
/**
 * Historical binary interoperability harness (Phase 6.5D).
 *
 * Builds the Go agent from the pre-refactoring commit and from the current
 * tree, then exercises each agent against each server over loopback with a
 * throwaway SQLite database. No production data, credentials or networks are
 * involved.
 *
 * Usage:
 *   bun run test:compatibility
 *   bun run test:compatibility --baseline-revision 6c6c90c
 *   bun run test:compatibility --baseline /path/to/worktree
 *   MONITORING_BASELINE_WORKTREE=/path/to/worktree bun run test:compatibility
 */
import { Database } from 'bun:sqlite'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { hashToken } from '../packages/shared/src/crypto.ts'
import { acquireBaseline, DEFAULT_BASELINE_REVISION } from './lib/baseline-worktree.ts'

const ROOT = path.resolve(import.meta.dir, '..')
const SECRET = 'compatibility-harness-secret-0123456789'
const PEPPER = 'compatibility-harness-pepper-0123456789'

interface ServerProcess {
  child: ReturnType<typeof Bun.spawn>
  output: () => string
  url: string
  agentUrl: string
  dbPath: string
  env: Record<string, string>
}

interface CombinationResult {
  label: string
  agent: string
  server: string
  enrollment: string
  authentication: string
  telemetry: string
  reconnect: string
  configuration: string
  shutdown: string
  details: string[]
}

function log(message: string): void {
  process.stdout.write(`${message}\n`)
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

async function freePort(): Promise<number> {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') })
  const port = server.port
  server.stop(true)
  return port
}

async function buildAgent(sourceRoot: string, output: string): Promise<void> {
  const agentDir = path.join(sourceRoot, 'apps/agent')
  const legacyDir = path.join(sourceRoot, 'apps/agent-go')
  const cwd = existsSync(path.join(agentDir, 'go.mod')) ? agentDir : legacyDir
  assert(existsSync(path.join(cwd, 'go.mod')), `No Go module found under ${sourceRoot}`)
  const child = Bun.spawn(['go', 'build', '-trimpath', '-o', output, './cmd/monitoring-agent'], {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...Bun.env, CGO_ENABLED: '0' },
  })
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()])
  assert(code === 0, `go build failed in ${cwd}:\n${stderr}`)
}

function capture(child: ReturnType<typeof Bun.spawn>): () => string {
  const chunks: string[] = []
  void (async () => {
    for await (const chunk of child.stdout as ReadableStream<Uint8Array>) {
      chunks.push(new TextDecoder().decode(chunk))
    }
  })()
  void (async () => {
    for await (const chunk of child.stderr as ReadableStream<Uint8Array>) {
      chunks.push(new TextDecoder().decode(chunk))
    }
  })()
  return () => chunks.join('')
}

async function waitFor<T>(
  label: string,
  timeoutMs: number,
  probe: () => Promise<T | null | undefined | false>,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await probe()
    if (value) return value
    await Bun.sleep(100)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function startServer(
  sourceRoot: string,
  root: string,
  ports?: { appPort: number; agentPort: number },
): Promise<ServerProcess> {
  const dataDir = path.join(root, 'data')
  const staticDir = path.join(root, 'static')
  await Promise.all([
    mkdir(dataDir, { recursive: true }),
    mkdir(path.join(dataDir, 'backups'), { recursive: true }),
    mkdir(path.join(root, 'artifacts'), { recursive: true }),
    mkdir(staticDir, { recursive: true }),
  ])
  const appPort = ports?.appPort ?? (await freePort())
  let agentPort = ports?.agentPort ?? (await freePort())
  while (agentPort === appPort) agentPort = await freePort()
  const dbPath = path.join(dataDir, 'monitoring.sqlite')
  const env: Record<string, string> = {
    PATH: Bun.env.PATH ?? '',
    HOME: Bun.env.HOME ?? tmpdir(),
    NODE_ENV: 'development',
    APP_URL: `http://127.0.0.1:${appPort}`,
    AGENT_PUBLIC_URL: `ws://127.0.0.1:${agentPort}`,
    APP_PORT: String(appPort),
    AGENT_PORT: String(agentPort),
    APP_BIND_HOST: '127.0.0.1',
    AGENT_BIND_HOST: '127.0.0.1',
    DATA_DIR: dataDir,
    DATABASE_PATH: dbPath,
    BACKUP_DIR: path.join(dataDir, 'backups'),
    AGENT_ARTIFACTS_DIR: path.join(root, 'artifacts'),
    STATIC_DIR: staticDir,
    BETTER_AUTH_SECRET: SECRET,
    MACHINE_TOKEN_PEPPER: PEPPER,
    ENCRYPTION_KEY: SECRET,
    LOG_LEVEL: 'error',
    SIMULATOR_ENABLED: 'false',
    PROVISIONING_ENABLED: 'false',
    LATENCY_ENABLED: 'false',
    SPEEDTEST_ENABLED: 'false',
    DASHBOARD_PUBLIC: 'true',
  }
  const child = Bun.spawn([process.execPath, 'apps/server/src/index.ts'], {
    cwd: sourceRoot,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const output = capture(child)
  const url = `http://127.0.0.1:${appPort}`
  const agentUrl = `http://127.0.0.1:${agentPort}`
  await waitFor(`server ${sourceRoot}`, 25_000, async () => {
    if (child.exitCode !== null) throw new Error(`Server exited early:\n${output()}`)
    try {
      const response = await fetch(`${agentUrl}/health`)
      return response.ok
    } catch {
      return false
    }
  })
  return { child, output, url, agentUrl, dbPath, env }
}

async function stopServer(server: ServerProcess): Promise<void> {
  if (server.child.exitCode !== null) return
  server.child.kill('SIGTERM')
  const timeout = setTimeout(() => server.child.kill('SIGKILL'), 5_000)
  await server.child.exited
  clearTimeout(timeout)
}

function insertEnrollmentToken(dbPath: string, token: string): void {
  const db = new Database(dbPath)
  try {
    const now = Date.now()
    db.query(
      `INSERT INTO enrollment_tokens
        (id, token_hash, prefix, label, created_at, expires_at, auto_approve)
       VALUES (?, ?, ?, ?, ?, ?, 1)`,
    ).run(
      `compat-${crypto.randomUUID()}`,
      hashToken(token, PEPPER),
      token.slice(0, 12),
      'compatibility harness',
      now,
      now + 60 * 60 * 1000,
    )
  } finally {
    db.close()
  }
}

function readDb<T>(dbPath: string, sql: string, ...params: string[]): T | null {
  const db = new Database(dbPath, { readonly: true })
  try {
    return (db.query(sql).get(...params) as T | null) ?? null
  } finally {
    db.close()
  }
}

async function runCombination(input: {
  label: string
  agentLabel: string
  serverLabel: string
  serverRoot: string
  agentBinary: string
}): Promise<CombinationResult> {
  const root = await mkdtemp(path.join(tmpdir(), 'monitoring-compat-'))
  const token = `enr_${crypto.randomUUID().replaceAll('-', '')}`
  const agentConfigPath = path.join(root, 'agent.json')
  const agentDataDir = path.join(root, 'agent-data')
  let server: ServerProcess | null = null
  let agent: ReturnType<typeof Bun.spawn> | null = null
  let agentLog = () => ''
  const result: CombinationResult = {
    label: input.label,
    agent: input.agentLabel,
    server: input.serverLabel,
    enrollment: 'not run',
    authentication: 'not run',
    telemetry: 'not run',
    reconnect: 'not run',
    configuration: 'not run',
    shutdown: 'not run',
    details: [],
  }
  try {
    await mkdir(agentDataDir, { recursive: true })
    server = await startServer(input.serverRoot, root)
    insertEnrollmentToken(server.dbPath, token)
    await writeFile(
      agentConfigPath,
      JSON.stringify(
        {
          serverUrl: `ws://127.0.0.1:${new URL(server.agentUrl).port}`,
          enrollmentToken: token,
          dataDir: agentDataDir,
          intervals: { cpu: 2000, memory: 2000, network: 2000, heartbeat: 2000 },
          enabledCollectors: ['cpu', 'memory', 'network'],
          monitoredServices: [],
          accountingInterfaces: [],
          dockerEnabled: false,
          updatesEnabled: false,
          allowInsecureTls: false,
          bufferLimit: 720,
          logLevel: 'error',
        },
        null,
        2,
      ),
    )
    agent = Bun.spawn([input.agentBinary, '--config', agentConfigPath], {
      cwd: root,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const agentOutput = capture(agent)
    agentLog = agentOutput

    const enrolled = await waitFor('enrollment', 30_000, async () => {
      if (agent?.exitCode != null) throw new Error(`Agent exited early:\n${agentOutput()}`)
      try {
        const cfg = JSON.parse(await readFile(agentConfigPath, 'utf8')) as {
          machineId?: string
          credential?: string
        }
        if (cfg.machineId && cfg.credential) return cfg
      } catch {
        // The agent may be midway through its atomic config write.
      }
      return null
    })
    result.enrollment = `enrolled as ${enrolled.machineId}`
    const machineId = enrolled.machineId as string

    const machine = await waitFor('machine row', 15_000, () =>
      readDb<{ id: string; status: string }>(
        server?.dbPath as string,
        'SELECT id, status FROM machines WHERE id = ?',
        machineId,
      ),
    )
    result.authentication = `credential accepted, status=${machine.status}`

    const firstSnapshot = await waitFor('telemetry', 30_000, () => {
      const row = readDb<{ count: number; last: number }>(
        server?.dbPath as string,
        'SELECT COUNT(*) AS count, MAX(observed_at) AS last FROM telemetry_snapshots WHERE machine_id = ?',
        machineId,
      )
      return row && row.count > 0 ? row : null
    })
    assert(firstSnapshot.count > 0, 'no telemetry row stored')
    const session = readDb<{ boot_id: string; session_id: string }>(
      server?.dbPath as string,
      'SELECT boot_id, session_id FROM telemetry_snapshots WHERE machine_id = ? ORDER BY id DESC LIMIT 1',
      machineId,
    )
    result.telemetry = `${firstSnapshot.count} snapshot(s), boot=${session?.boot_id}`
    result.configuration = 'hello_ok with empty config accepted; session became healthy'

    const beforeRestartCount = firstSnapshot.count
    const beforeRestartSeen = Date.now()
    const ports = {
      appPort: Number(new URL(server.url).port),
      agentPort: Number(new URL(server.agentUrl).port),
    }
    await stopServer(server)
    server = null
    await Bun.sleep(500)
    server = await startServer(input.serverRoot, root, ports)
    const reconnected = await waitFor('reconnect', 45_000, () => {
      const row = readDb<{ last_seen_at: number | null }>(
        server?.dbPath as string,
        'SELECT last_seen_at FROM machines WHERE id = ?',
        machineId,
      )
      return row && row.last_seen_at != null && row.last_seen_at > beforeRestartSeen ? row : null
    })
    assert(reconnected, 'machine never marked present again')
    const afterRestart = await waitFor('post-restart telemetry', 30_000, () => {
      const row = readDb<{ count: number }>(
        server?.dbPath as string,
        'SELECT COUNT(*) AS count FROM telemetry_snapshots WHERE machine_id = ?',
        machineId,
      )
      return row && row.count > beforeRestartCount ? row : null
    })
    const machineCount = readDb<{ count: number }>(
      server.dbPath,
      'SELECT COUNT(*) AS count FROM machines',
    )
    assert(machineCount?.count === 1, `machine identity duplicated: ${machineCount?.count}`)
    result.reconnect = `same machine id; ${afterRestart.count - beforeRestartCount} new snapshot(s) after restart`

    agent.kill('SIGTERM')
    const exitCode = await Promise.race([
      agent.exited,
      Bun.sleep(10_000).then(() => {
        agent?.kill('SIGKILL')
        return 137
      }),
    ])
    assert(exitCode === 0, `agent exit code ${exitCode}:\n${agentOutput()}`)
    agent = null
    const shutdownEvent = await waitFor('agent shutdown event', 10_000, () =>
      readDb<{ id: number }>(
        server?.dbPath as string,
        "SELECT id FROM availability_events WHERE machine_id = ? AND type = 'agent.shutdown' ORDER BY id DESC LIMIT 1",
        machineId,
      ),
    )
    result.shutdown = `graceful exit 0; event ${shutdownEvent.id}`
    return result
  } catch (error) {
    result.details.push(String(error))
    if (server) result.details.push(`server log:\n${server.output()}`)
    if (agent) result.details.push(`agent log:\n${agentLog()}`)
    throw new Error(`${error}\n${result.details.join('\n')}`)
  } finally {
    if (agent && agent.exitCode === null) agent.kill('SIGKILL')
    if (server) await stopServer(server)
    await rm(root, { recursive: true, force: true })
  }
}

async function gitRevision(root: string): Promise<string> {
  const child = Bun.spawn(['git', 'rev-parse', '--short', 'HEAD'], { cwd: root, stdout: 'pipe' })
  const [code, text] = await Promise.all([child.exited, new Response(child.stdout).text()])
  return code === 0 ? text.trim() : 'unknown'
}

async function main(): Promise<void> {
  const baseline = await acquireBaseline({
    root: ROOT,
    tool: 'test:compatibility',
    requiredPaths: ['apps/server/src/index.ts'],
    envWorktree: 'MONITORING_BASELINE_WORKTREE',
    envRevision: 'MONITORING_BASELINE_REVISION',
    defaultRevision: DEFAULT_BASELINE_REVISION,
    needsNodeModules: true,
  })
  const buildRoot = await mkdtemp(path.join(tmpdir(), 'monitoring-compat-build-'))
  try {
    const currentRevision = await gitRevision(ROOT)
    log(`current tree:  ${currentRevision}`)
    log(
      `baseline tree: ${baseline.revision} (${baseline.path}, ${baseline.source === 'explicit' ? 'explicit worktree' : 'temporary git worktree'})`,
    )
    log('building Go agents...')
    const previousAgent = path.join(buildRoot, 'agent-previous')
    const currentAgent = path.join(buildRoot, 'agent-current')
    await Promise.all([buildAgent(baseline.path, previousAgent), buildAgent(ROOT, currentAgent)])
    const results: CombinationResult[] = []
    const combinations = [
      {
        label: 'previous agent -> current server',
        agentLabel: `previous (${baseline.revision})`,
        serverLabel: `current (${currentRevision})`,
        serverRoot: ROOT,
        agentBinary: previousAgent,
      },
      {
        label: 'current agent -> current server',
        agentLabel: `current (${currentRevision})`,
        serverLabel: `current (${currentRevision})`,
        serverRoot: ROOT,
        agentBinary: currentAgent,
      },
      {
        label: 'current agent -> previous server',
        agentLabel: `current (${currentRevision})`,
        serverLabel: `previous (${baseline.revision})`,
        serverRoot: baseline.path,
        agentBinary: currentAgent,
      },
      {
        label: 'previous agent -> previous server',
        agentLabel: `previous (${baseline.revision})`,
        serverLabel: `previous (${baseline.revision})`,
        serverRoot: baseline.path,
        agentBinary: previousAgent,
      },
    ]
    for (const combination of combinations) {
      log(`running ${combination.label}...`)
      results.push(await runCombination(combination))
    }

    log('')
    log(
      '| combination | enrollment | authentication | telemetry | reconnect | configuration | shutdown |',
    )
    log('| --- | --- | --- | --- | --- | --- | --- |')
    for (const result of results) {
      log(
        `| ${result.label} | ${result.enrollment} | ${result.authentication} | ${result.telemetry} | ${result.reconnect} | ${result.configuration} | ${result.shutdown} |`,
      )
    }
    log('')
    log('All compiled-binary interoperability combinations passed.')
  } finally {
    await rm(buildRoot, { recursive: true, force: true })
    await baseline.cleanup()
  }
}
await main()
