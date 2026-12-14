#!/usr/bin/env bun
/**
 * Bounded local reliability simulation (Phase 6.5G).
 *
 * Starts a real server on loopback with a throwaway database, enrolls synthetic
 * agents, streams telemetry and drives dashboard queries. It never contacts a
 * real machine or external service.
 *
 * Usage:
 *   bun run benchmark:soak
 *   bun run benchmark:soak --machines 20 --seconds 120 --dashboards 2
 *   SOAK_MACHINES=20 SOAK_SECONDS=120 bun run benchmark:soak
 *   SOAK_DASHBOARD_CLIENTS=2 SOAK_RECONNECT_INTERVAL=10 bun run benchmark:soak
 */
import { Database } from 'bun:sqlite'
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { hashToken, randomToken, tokenPrefix } from '../packages/shared/src/crypto.ts'

const ROOT = path.resolve(import.meta.dir, '..')

function flag(name: string): string | undefined {
  const index = Bun.argv.indexOf(`--${name}`)
  if (index >= 0) return Bun.argv[index + 1]
  const inline = Bun.argv.find((argument) => argument.startsWith(`--${name}=`))
  return inline?.slice(name.length + 3)
}

const MACHINES = clampInt(flag('machines') ?? Bun.env.SOAK_MACHINES, 5, 1, 500)
const SECONDS = clampInt(flag('seconds') ?? Bun.env.SOAK_SECONDS, 20, 5, 86_400)
const RECONNECT_INTERVAL = clampInt(
  flag('reconnect') ?? Bun.env.SOAK_RECONNECT_INTERVAL,
  10,
  2,
  3600,
)
const DASHBOARD_CLIENTS = clampInt(flag('dashboards') ?? Bun.env.SOAK_DASHBOARD_CLIENTS, 1, 1, 8)
const TELEMETRY_INTERVAL_MS = 1000
const ADMIN_EMAIL = 'soak-admin@example.test'
const ADMIN_PASSWORD = 'soak-password-0123456789'
const SECRET = 'soak-harness-secret-0123456789abcdef'
const PEPPER = 'soak-harness-pepper-0123456789abcdef'

function clampInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const value = Number(raw ?? fallback)
  if (!Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
  return sorted[index] ?? 0
}

async function freePort(): Promise<number> {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') })
  const port = server.port
  server.stop(true)
  return port
}

async function fileBytes(file: string): Promise<number> {
  try {
    return (await stat(file)).size
  } catch {
    return 0
  }
}

function rssMb(pid: number): number {
  try {
    const text = Bun.spawnSync(['ps', '-o', 'rss=', '-p', String(pid)])
      .stdout.toString()
      .trim()
    return Math.round((Number(text) || 0) / 1024)
  } catch {
    return 0
  }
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

/**
 * Enrollment is deliberately rate limited (10 attempts/hour/IP). A soak with
 * more synthetic machines therefore seeds the remainder directly in the
 * throwaway database. This keeps the real enrollment path exercised without
 * weakening the production limit.
 */
function seedAgentDirectly(
  dbPath: string,
  index: number,
): { machineId: string; credential: string } {
  const machineId = `sim-soak-${index}`
  const credential = randomToken('mch', 32)
  const db = new Database(dbPath)
  try {
    const now = Date.now()
    db.query(
      `INSERT INTO machines (id, display_name, hostname, status, monitoring_enabled)
       VALUES (?, ?, ?, 'offline', 1)`,
    ).run(machineId, `soak-${index}`, `soak-${index}`)
    db.query(
      `INSERT INTO machine_credentials
        (id, machine_id, token_hash, prefix, label, created_at)
       VALUES (?, ?, ?, ?, 'soak', ?)`,
    ).run(
      `soak-credential-${index}`,
      machineId,
      hashToken(credential, PEPPER),
      tokenPrefix(credential),
      now,
    )
  } finally {
    db.close()
  }
  return { machineId, credential }
}

interface AgentState {
  id: number
  machineId: string | null
  credential: string | null
  socket: WebSocket | null
  connected: boolean
  reconnects: number
  messagesSent: number
  telemetrySent: number
  lastSeq: number
  timers: ReturnType<typeof setInterval>[]
}

function telemetryMessage(state: AgentState, observedAt: number) {
  const base = 1024 * 1024 * 1024
  return {
    type: 'telemetry_batch',
    seq: state.lastSeq,
    bootId: `boot-soak-${state.id}`,
    sessionId: `session-soak-${state.id}-0001`,
    items: [
      {
        seq: state.lastSeq,
        observedAt,
        snapshot: {
          cpu: {
            usagePct: 10 + (state.id % 70),
            userPct: 5,
            systemPct: 5,
            idlePct: 90 - (state.id % 70),
            iowaitPct: 0,
            stealPct: 0,
            perCorePct: [10, 12, 14, 16],
            load1: 0.5,
            load5: 0.4,
            load15: 0.3,
            frequencyMhz: 2400,
            temperatureMaxC: 48,
            physicalCores: 4,
            logicalCores: 4,
          },
          memory: {
            totalBytes: 8 * base,
            usedBytes: (2 + (state.id % 4)) * base,
            availableBytes: (6 - (state.id % 4)) * base,
            cachedBytes: base,
            buffersBytes: base / 2,
            swapTotalBytes: 2 * base,
            swapUsedBytes: 0,
          },
          uptimeSeconds: 3600 + state.id,
          processCount: 120,
          filesystems: [
            {
              mount: '/',
              device: '/dev/sda1',
              fsType: 'ext4',
              totalBytes: 100 * base,
              usedBytes: (20 + state.id) * base,
              availableBytes: (80 - state.id) * base,
              usedPct: 20 + state.id,
            },
          ],
          disks: [
            {
              device: 'sda',
              readBytes: state.telemetrySent * 4096,
              writeBytes: state.telemetrySent * 8192,
              readOps: state.telemetrySent * 10,
              writeOps: state.telemetrySent * 20,
              readBps: 1000,
              writeBps: 2000,
              utilizationPct: 1,
              latencyMs: 0.4,
            },
          ],
          network: [
            {
              interface: 'eth0',
              rxBytes: state.telemetrySent * 100_000,
              txBytes: state.telemetrySent * 50_000,
              rxPackets: state.telemetrySent * 100,
              txPackets: state.telemetrySent * 50,
              rxErrors: 0,
              txErrors: 0,
              rxDropped: 0,
              txDropped: 0,
              rxBps: 100_000,
              txBps: 50_000,
              linkUp: true,
              speedMbps: 1000,
              addresses: ['192.0.2.10/24'],
              classification: 'ethernet',
            },
          ],
          temperatures: [],
          gpus: [],
        },
      },
    ],
  }
}

async function main() {
  const root = await mkdtemp(path.join(tmpdir(), 'monitoring-soak-'))
  const dataDir = path.join(root, 'data')
  const dbPath = path.join(dataDir, 'monitoring.sqlite')
  await Promise.all([
    mkdir(dataDir, { recursive: true }),
    mkdir(path.join(dataDir, 'backups'), { recursive: true }),
    mkdir(path.join(root, 'artifacts'), { recursive: true }),
    mkdir(path.join(root, 'static'), { recursive: true }),
  ])
  const appPort = await freePort()
  let agentPort = await freePort()
  while (agentPort === appPort) agentPort = await freePort()
  const base = `http://127.0.0.1:${appPort}`
  const agentBase = `http://127.0.0.1:${agentPort}`
  const output: string[] = []
  const child = Bun.spawn([process.execPath, 'apps/server/src/index.ts'], {
    cwd: ROOT,
    env: {
      PATH: Bun.env.PATH ?? '',
      HOME: Bun.env.HOME ?? tmpdir(),
      NODE_ENV: 'development',
      APP_URL: base,
      AGENT_PUBLIC_URL: `ws://127.0.0.1:${agentPort}`,
      APP_PORT: String(appPort),
      AGENT_PORT: String(agentPort),
      APP_BIND_HOST: '127.0.0.1',
      AGENT_BIND_HOST: '127.0.0.1',
      DATA_DIR: dataDir,
      DATABASE_PATH: dbPath,
      BACKUP_DIR: path.join(dataDir, 'backups'),
      AGENT_ARTIFACTS_DIR: path.join(root, 'artifacts'),
      STATIC_DIR: path.join(root, 'static'),
      BETTER_AUTH_SECRET: SECRET,
      MACHINE_TOKEN_PEPPER: PEPPER,
      ENCRYPTION_KEY: SECRET,
      ADMIN_EMAIL,
      ADMIN_PASSWORD,
      LOG_LEVEL: 'error',
      SIMULATOR_ENABLED: 'false',
      PROVISIONING_ENABLED: 'false',
      LATENCY_ENABLED: 'false',
      SPEEDTEST_ENABLED: 'false',
      DASHBOARD_PUBLIC: 'true',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  for (const stream of [child.stdout, child.stderr] as ReadableStream<Uint8Array>[]) {
    void (async () => {
      for await (const chunk of stream) {
        const text = new TextDecoder().decode(chunk)
        output.push(text)
        if (output.length > 200) output.shift()
      }
    })()
  }

  const agents: AgentState[] = []
  const sockets: WebSocket[] = []
  const httpLatencies: number[] = []
  let requestCount = 0
  let httpErrors = 0
  let wsMessages = 0
  const wsErrors: string[] = []
  let dashboardReconnects = 0
  let cookie = ''
  let stopped = false
  let persistedTelemetry = 0
  let persistedMachines = 0
  const peak = { rssMb: 0, dbBytes: 0, walBytes: 0 }
  const samples: Array<{ at: number; rssMb: number; dbBytes: number; walBytes: number }> = []

  const api = async (pathname: string, init: RequestInit = {}) => {
    const started = performance.now()
    const response = await fetch(`${base}${pathname}`, {
      ...init,
      headers: { ...(init.headers ?? {}), cookie },
    })
    httpLatencies.push(performance.now() - started)
    requestCount += 1
    if (!response.ok) {
      httpErrors += 1
      output.push(`HTTP ${response.status} ${init.method ?? 'GET'} ${pathname}`)
    }
    return response
  }

  function connectAgent(state: AgentState, credential: string): void {
    const socket = new WebSocket(`ws://127.0.0.1:${agentPort}/ws/agent`, {
      headers: { Authorization: `Bearer ${credential}` },
    } as never)
    state.socket = socket
    sockets.push(socket)
    socket.onopen = () => {
      state.connected = true
      state.lastSeq += 1
      socket.send(
        JSON.stringify({
          type: 'announce',
          seq: state.lastSeq,
          protocolVersion: 1,
          agentVersion: '0.6.0',
          machineId: state.machineId,
          bootId: `boot-soak-${state.id}`,
          sessionId: `session-soak-${state.id}-0001`,
          hostname: `soak-${state.id}`,
          startedAt: Date.now() - 3600_000,
          os: {
            distribution: 'Debian',
            distributionVersion: '12',
            kernel: '6.1',
            arch: 'x64',
          },
          hardwareSummary: {
            cpuModel: 'soak',
            physicalCores: 4,
            logicalCores: 4,
            totalMemoryBytes: 8 * 1024 ** 3,
          },
          collectors: [],
          interfaces: [],
          capabilities: ['commands'],
        }),
      )
      const timer = setInterval(() => {
        if (!state.connected || socket.readyState !== WebSocket.OPEN) return
        state.lastSeq += 1
        socket.send(JSON.stringify(telemetryMessage(state, Date.now())))
        state.telemetrySent += 1
        state.messagesSent += 1
      }, TELEMETRY_INTERVAL_MS)
      state.timers.push(timer)
    }
    socket.onmessage = (event) => {
      wsMessages += 1
      try {
        const message = JSON.parse(String(event.data)) as { type?: string; message?: string }
        if (message.type === 'error') {
          wsErrors.push(`agent ${state.id}: ${message.message ?? 'unknown error'}`)
        }
      } catch {
        wsErrors.push(`agent ${state.id}: non-JSON message`)
      }
    }
    socket.onclose = () => {
      state.connected = false
      for (const timer of state.timers) clearInterval(timer)
      state.timers = []
    }
    socket.onerror = () => {
      output.push(`agent ${state.id} websocket error`)
    }
  }

  function reconnectAgent(state: AgentState): void {
    if (!state.credential) return
    state.reconnects += 1
    try {
      if (state.socket?.readyState === WebSocket.OPEN) state.socket.close()
    } catch {
      // already closed
    }
    connectAgent(state, state.credential)
  }

  try {
    await waitFor('server health', 25_000, async () => {
      if (child.exitCode !== null) throw new Error(`server exited early:\n${output.join('')}`)
      return fetch(`${agentBase}/health`)
        .then((response) => response.ok)
        .catch(() => false)
    })

    const login = await fetch(`${base}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
    })
    if (!login.ok) throw new Error(`login failed: ${login.status} ${await login.text()}`)
    cookie = login.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ')

    for (let i = 0; i < MACHINES; i += 1) {
      let result: { machineId: string; credential: string }
      if (i >= 10) {
        result = seedAgentDirectly(dbPath, i)
      } else {
        const tokenResponse = await api('/api/v1/enrollment-tokens', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            label: `soak-${i}`,
            ttlSeconds: 3600,
            autoApprove: true,
          }),
        })
        if (!tokenResponse.ok) throw new Error(`token ${i} failed: ${await tokenResponse.text()}`)
        const token = (await tokenResponse.json()) as { token: string }
        const enrolled = await fetch(`${agentBase}/api/v1/agents/enroll`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            token: token.token,
            machineId: `sim-soak-${i}`,
            hostname: `soak-${i}`,
            os: 'Debian',
            osVersion: '12',
            kernel: '6.1',
            arch: 'x64',
            agentVersion: '0.6.0',
            protocolVersion: 1,
          }),
        })
        if (!enrolled.ok) throw new Error(`enroll ${i} failed: ${await enrolled.text()}`)
        result = (await enrolled.json()) as { machineId: string; credential: string }
      }
      const state: AgentState = {
        id: i,
        machineId: result.machineId,
        credential: result.credential,
        socket: null,
        connected: false,
        reconnects: 0,
        messagesSent: 0,
        telemetrySent: 0,
        lastSeq: 0,
        timers: [],
      }
      agents.push(state)
      connectAgent(state, result.credential)
    }

    let dashboard: WebSocket | null = null
    const connectDashboard = () => {
      const socket = new WebSocket(`ws://127.0.0.1:${appPort}/ws/dashboard`, {
        headers: { cookie, Origin: base },
      } as never)
      dashboard = socket
      sockets.push(socket)
      socket.onopen = () => {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'subscribe' }))
        }
      }
      socket.onmessage = (event) => {
        wsMessages += 1
        try {
          const message = JSON.parse(String(event.data)) as { type?: string; message?: string }
          if (message.type === 'error') {
            wsErrors.push(`dashboard: ${message.message ?? 'unknown error'}`)
          }
        } catch {
          wsErrors.push('dashboard: non-JSON message')
        }
      }
      socket.onclose = () => {
        if (!stopped && dashboard === socket && dashboardReconnects < 3) {
          dashboardReconnects += 1
          setTimeout(connectDashboard, 1000)
        }
      }
    }
    for (let i = 0; i < DASHBOARD_CLIENTS; i += 1) connectDashboard()

    await waitFor('agents connect', 10_000, () => agents.every((agent) => agent.connected))
    await waitFor('first telemetry', 10_000, async () => {
      const response = await api('/api/v1/machines')
      const body = (await response.json()) as { machines?: Array<{ id: string }> }
      return (body.machines?.length ?? 0) >= MACHINES
    })

    const started = Date.now()
    const deadline = started + SECONDS * 1000
    let nextReconnect = started + RECONNECT_INTERVAL * 1000
    let tick = 0
    while (Date.now() < deadline) {
      tick += 1
      const machineId = agents[tick % agents.length]?.machineId
      const queryPaths = ['/api/v1/overview', '/api/v1/machines']
      const networkTo = Date.now()
      queryPaths.push(`/api/v1/network?from=${networkTo - 86_400_000}&to=${networkTo}`)
      if (machineId) {
        const to = Date.now()
        queryPaths.push(
          `/api/v1/machines/${machineId}/history?from=${to - 3600_000}&to=${to}&resolution=auto`,
        )
        queryPaths.push(`/api/v1/machines/${machineId}/latest`)
      }
      for (const pathname of queryPaths) {
        const response = await api(pathname)
        await response.arrayBuffer()
      }
      if (Date.now() >= nextReconnect) {
        nextReconnect += RECONNECT_INTERVAL * 1000
        const victim = agents[Math.floor(Math.random() * agents.length)]
        if (victim) reconnectAgent(victim)
        if (tick % 2 === 0 && DashboardClients()) {
          try {
            if (dashboard?.readyState === WebSocket.OPEN) dashboard.close()
          } catch {
            // closed
          }
        }
      }
      const dbBytes = await fileBytes(dbPath)
      const walBytes = await fileBytes(`${dbPath}-wal`)
      const rss = rssMb(child.pid)
      peak.dbBytes = Math.max(peak.dbBytes, dbBytes)
      peak.walBytes = Math.max(peak.walBytes, walBytes)
      peak.rssMb = Math.max(peak.rssMb, rss)
      samples.push({ at: Date.now(), rssMb: rss, dbBytes, walBytes })
      await Bun.sleep(1000)
    }
  } finally {
    stopped = true
    for (const agent of agents) {
      for (const timer of agent.timers) clearInterval(timer)
      try {
        if (agent.socket?.readyState === WebSocket.OPEN) agent.socket.close()
      } catch {
        // closed
      }
    }
    for (const socket of sockets) {
      try {
        if (socket.readyState === WebSocket.OPEN) socket.close()
      } catch {
        // closed
      }
    }
    if (child.exitCode === null) {
      child.kill('SIGTERM')
      const timeout = setTimeout(() => child.kill('SIGKILL'), 5_000)
      await child.exited
      clearTimeout(timeout)
    }
    try {
      const db = new Database(dbPath, { readonly: true })
      try {
        persistedTelemetry = (
          db.query(`SELECT count(*) AS n FROM telemetry_snapshots`).get() as { n: number }
        ).n
        persistedMachines = (
          db.query(`SELECT count(*) AS n FROM machines WHERE id LIKE 'sim-soak-%'`).get() as {
            n: number
          }
        ).n
      } finally {
        db.close()
      }
    } catch {
      // The server may have failed before creating the schema.
    }
    await rm(root, { recursive: true, force: true })
  }

  const mid = samples[Math.floor(samples.length / 2)]
  const last = samples[samples.length - 1]
  const summary = {
    generatedAt: new Date().toISOString(),
    workload: {
      machines: MACHINES,
      seconds: SECONDS,
      telemetryIntervalMs: TELEMETRY_INTERVAL_MS,
      dashboardClients: DASHBOARD_CLIENTS,
      reconnectIntervalSeconds: RECONNECT_INTERVAL,
    },
    http: {
      requests: requestCount,
      errors: httpErrors,
      latencyMs: {
        p50: percentile(httpLatencies, 50),
        p95: percentile(httpLatencies, 95),
        p99: percentile(httpLatencies, 99),
      },
    },
    websocket: {
      messages: wsMessages,
      errors: wsErrors.slice(0, 20),
      agentReconnects: agents.reduce((sum, agent) => sum + agent.reconnects, 0),
      dashboardReconnects,
    },
    telemetry: {
      samplesSent: agents.reduce((sum, agent) => sum + agent.telemetrySent, 0),
      persistedRows: persistedTelemetry,
      persistedMachines,
    },
    resources: {
      peakRssMb: peak.rssMb,
      midRssMb: mid?.rssMb ?? 0,
      finalRssMb: last?.rssMb ?? 0,
      peakDbMb: Math.round((peak.dbBytes / 1048576) * 100) / 100,
      peakWalMb: Math.round((peak.walBytes / 1048576) * 100) / 100,
    },
    serverExitCode: child.exitCode,
  }
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`)
  const samplesSent = agents.reduce((sum, agent) => sum + agent.telemetrySent, 0)
  if (
    httpErrors > 0 ||
    wsErrors.length > 0 ||
    child.exitCode !== 0 ||
    persistedTelemetry < samplesSent * 0.95
  ) {
    process.exitCode = 1
  }
}

function DashboardClients(): boolean {
  return DASHBOARD_CLIENTS > 0
}

await main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`)
  process.exit(1)
})
