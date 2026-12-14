import { randomUUID } from 'node:crypto'
import dns from 'node:dns/promises'
import net from 'node:net'
import tls from 'node:tls'
import type { AppDatabase } from '@monitoring/database'
import { monitorChecks, syntheticMonitors } from '@monitoring/database'
import type { MonitorCheckDTO, SyntheticMonitorDTO } from '@monitoring/protocol'
import { desc, eq, lt } from 'drizzle-orm'
import { isPrivateAddress } from '../auth/security.ts'
import type { AppConfig } from '../config.ts'
import type { EventBus } from '../events.ts'
import type { Logger } from '../logger.ts'
import { assertExternalExecutionAllowed, externalExecutionAllowed } from './execution.ts'

const BLOCKED_ADDRESSES = new Set([
  '169.254.169.254',
  '100.100.100.200',
  'fd00:ec2::254',
  'metadata.google.internal',
])

export interface MonitorInput {
  name: string
  type: 'http' | 'https' | 'tcp' | 'dns' | 'tls'
  target: string
  machineId?: string | null
  intervalSeconds?: number
  timeoutMs?: number
  expectedStatus?: number | null
  expectedResult?: string | null
  failureThreshold?: number
  recoveryThreshold?: number
  maintenance?: boolean
  enabled?: boolean
  authorizedPrivate?: boolean
}

export class MonitorService {
  private timer: ReturnType<typeof setInterval> | null = null
  private running = new Set<string>()

  constructor(
    private readonly db: AppDatabase,
    private readonly bus: EventBus,
    private readonly logger: Logger,
    private readonly config: Pick<AppConfig, 'demoMode'>,
  ) {
    void this.logger
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.tick(), 5_000)
    this.timer.unref?.()
    setTimeout(() => void this.tick(), 3_000).unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  list(): SyntheticMonitorDTO[] {
    return this.db
      .select()
      .from(syntheticMonitors)
      .orderBy(syntheticMonitors.name)
      .all()
      .map(mapMonitor)
  }

  get(id: string): SyntheticMonitorDTO | null {
    const row = this.db.select().from(syntheticMonitors).where(eq(syntheticMonitors.id, id)).get()
    return row ? mapMonitor(row) : null
  }

  checks(id: string, limit = 100): MonitorCheckDTO[] {
    return this.db
      .select()
      .from(monitorChecks)
      .where(eq(monitorChecks.monitorId, id))
      .orderBy(desc(monitorChecks.checkedAt))
      .limit(Math.min(limit, 500))
      .all()
      .map((row) => ({
        id: row.id,
        monitorId: row.monitorId,
        checkedAt: row.checkedAt,
        success: row.success,
        latencyMs: row.latencyMs,
        statusCode: row.statusCode,
        error: row.error,
        tlsExpiresAt: row.tlsExpiresAt,
      }))
  }

  async create(input: MonitorInput): Promise<SyntheticMonitorDTO> {
    validateInput(input)
    const now = Date.now()
    const row = this.db
      .insert(syntheticMonitors)
      .values({
        id: randomUUID(),
        name: input.name,
        type: input.type,
        target: input.target,
        machineId: input.machineId ?? null,
        intervalSeconds: input.intervalSeconds ?? 60,
        timeoutMs: input.timeoutMs ?? 10_000,
        expectedStatus: input.expectedStatus ?? null,
        expectedResult: input.expectedResult ?? null,
        failureThreshold: input.failureThreshold ?? 3,
        recoveryThreshold: input.recoveryThreshold ?? 2,
        maintenance: input.maintenance ?? false,
        enabled: input.enabled ?? true,
        authorizedPrivate: input.authorizedPrivate ?? false,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get()
    this.bus.emit('monitor.changed', { monitorId: row.id })
    return mapMonitor(row)
  }

  update(id: string, input: Partial<MonitorInput>): SyntheticMonitorDTO | null {
    const existing = this.db
      .select()
      .from(syntheticMonitors)
      .where(eq(syntheticMonitors.id, id))
      .get()
    if (!existing) return null
    validateInput({ ...mapMonitor(existing), ...input } as MonitorInput)
    this.db
      .update(syntheticMonitors)
      .set({
        name: input.name ?? existing.name,
        type: input.type ?? existing.type,
        target: input.target ?? existing.target,
        machineId: input.machineId === undefined ? existing.machineId : input.machineId,
        intervalSeconds: input.intervalSeconds ?? existing.intervalSeconds,
        timeoutMs: input.timeoutMs ?? existing.timeoutMs,
        expectedStatus:
          input.expectedStatus === undefined ? existing.expectedStatus : input.expectedStatus,
        expectedResult:
          input.expectedResult === undefined ? existing.expectedResult : input.expectedResult,
        failureThreshold: input.failureThreshold ?? existing.failureThreshold,
        recoveryThreshold: input.recoveryThreshold ?? existing.recoveryThreshold,
        maintenance: input.maintenance ?? existing.maintenance,
        enabled: input.enabled ?? existing.enabled,
        authorizedPrivate: input.authorizedPrivate ?? existing.authorizedPrivate,
        updatedAt: Date.now(),
      })
      .where(eq(syntheticMonitors.id, id))
      .run()
    this.bus.emit('monitor.changed', { monitorId: id })
    return this.get(id)
  }

  remove(id: string): void {
    this.db.delete(syntheticMonitors).where(eq(syntheticMonitors.id, id)).run()
    this.bus.emit('monitor.changed', { monitorId: id })
  }

  async checkNow(id: string): Promise<MonitorCheckDTO | null> {
    const row = this.db.select().from(syntheticMonitors).where(eq(syntheticMonitors.id, id)).get()
    if (!row) return null
    await this.runCheck(row)
    const check = this.db
      .select()
      .from(monitorChecks)
      .where(eq(monitorChecks.monitorId, id))
      .orderBy(desc(monitorChecks.checkedAt))
      .limit(1)
      .get()
    return check
      ? {
          id: check.id,
          monitorId: check.monitorId,
          checkedAt: check.checkedAt,
          success: check.success,
          latencyMs: check.latencyMs,
          statusCode: check.statusCode,
          error: check.error,
          tlsExpiresAt: check.tlsExpiresAt,
        }
      : null
  }

  pruneChecks(days = 90): void {
    this.db
      .delete(monitorChecks)
      .where(lt(monitorChecks.checkedAt, Date.now() - days * 86_400_000))
      .run()
  }

  private async tick(): Promise<void> {
    if (!externalExecutionAllowed(this.config)) return
    const rows = this.db
      .select()
      .from(syntheticMonitors)
      .where(eq(syntheticMonitors.enabled, true))
      .all()
    const now = Date.now()
    for (const row of rows) {
      if (this.running.has(row.id)) continue
      if (row.lastCheckedAt && now - row.lastCheckedAt < row.intervalSeconds * 1000) continue
      this.running.add(row.id)
      void this.runCheck(row).finally(() => this.running.delete(row.id))
      if (this.running.size >= 5) break
    }
  }

  private async runCheck(row: typeof syntheticMonitors.$inferSelect): Promise<void> {
    assertExternalExecutionAllowed(this.config, 'synthetic-monitor')
    const startedAt = Date.now()
    let success = false
    let latencyMs: number | null = null
    let statusCode: number | null = null
    let error: string | null = null
    let tlsExpiresAt: number | null = null
    try {
      const result = await executeCheck(row)
      success = result.success
      latencyMs = result.latencyMs
      statusCode = result.statusCode ?? null
      tlsExpiresAt = result.tlsExpiresAt ?? null
      error = result.error ?? null
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught)
      latencyMs = Date.now() - startedAt
    }
    const checkedAt = Date.now()
    let status = row.status
    this.db.transaction((tx) => {
      tx.insert(monitorChecks)
        .values({
          monitorId: row.id,
          checkedAt,
          success,
          latencyMs,
          statusCode,
          error,
          tlsExpiresAt,
        })
        .run()
      const failures = success ? 0 : row.consecutiveFailures + 1
      const successes = success ? row.consecutiveSuccesses + 1 : 0
      if (!success && failures >= row.failureThreshold) status = 'down'
      if (success && successes >= row.recoveryThreshold) status = 'up'
      if (status === 'unknown' && success) status = 'up'
      tx.update(syntheticMonitors)
        .set({
          status,
          lastCheckedAt: checkedAt,
          lastLatencyMs: latencyMs,
          lastError: error,
          tlsExpiresAt: tlsExpiresAt ?? row.tlsExpiresAt,
          consecutiveFailures: failures,
          consecutiveSuccesses: successes,
          updatedAt: checkedAt,
        })
        .where(eq(syntheticMonitors.id, row.id))
        .run()
    })
    if (status !== row.status) {
      this.bus.emit('monitor.changed', { monitorId: row.id })
    }
  }
}

interface CheckResult {
  success: boolean
  latencyMs: number
  statusCode?: number | null
  error?: string | null
  tlsExpiresAt?: number | null
}

async function executeCheck(row: typeof syntheticMonitors.$inferSelect): Promise<CheckResult> {
  if (row.type === 'http' || row.type === 'https') {
    return checkHttp(row)
  }
  if (row.type === 'tcp') return checkTcp(row)
  if (row.type === 'dns') return checkDns(row)
  if (row.type === 'tls') return checkTls(row)
  throw new Error(`Unsupported monitor type ${row.type}`)
}

async function checkHttp(row: typeof syntheticMonitors.$inferSelect): Promise<CheckResult> {
  const raw = row.target.includes('://') ? row.target : `${row.type}://${row.target}`
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('Invalid URL')
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('URL must use HTTP or HTTPS')
  const started = performance.now()
  let current = url
  for (let hop = 0; hop < 5; hop++) {
    await assertTargetAllowed(current.hostname, row.authorizedPrivate)
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), row.timeoutMs)
    try {
      const response = await fetch(current, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'user-agent': 'InfrastructureMonitoring/0.1 (+synthetic-monitor)' },
      })
      if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
        await response.body?.cancel()
        current = new URL(response.headers.get('location')!, current)
        continue
      }
      await response.body?.cancel()
      const latencyMs = performance.now() - started
      const expected = row.expectedStatus
      const ok =
        expected !== null
          ? response.status === expected
          : response.status >= 200 && response.status < 400
      let tlsExpiresAt: number | null = null
      if (current.protocol === 'https:') {
        tlsExpiresAt = await certificateExpiry(current.hostname, Number(current.port || 443)).catch(
          () => null,
        )
      }
      return {
        success: ok,
        latencyMs,
        statusCode: response.status,
        error: ok ? null : `Expected ${expected ?? '2xx/3xx'}, received ${response.status}`,
        tlsExpiresAt,
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error(`Timed out after ${row.timeoutMs}ms`)
      }
      throw error
    } finally {
      clearTimeout(timeout)
    }
  }
  throw new Error('Too many redirects')
}

async function checkTcp(row: typeof syntheticMonitors.$inferSelect): Promise<CheckResult> {
  const target = row.target.replace(/^tcp:\/\//, '')
  const parsed = parseHostPort(target, 0)
  await assertTargetAllowed(parsed.host, row.authorizedPrivate)
  const started = performance.now()
  await new Promise<void>((resolve, reject) => {
    const socket = net.createConnection({ host: parsed.host, port: parsed.port })
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new Error(`Timed out after ${row.timeoutMs}ms`))
    }, row.timeoutMs)
    socket.once('connect', () => {
      clearTimeout(timer)
      socket.end()
      resolve()
    })
    socket.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    socket.once('timeout', () => {
      clearTimeout(timer)
      socket.destroy()
      reject(new Error(`Timed out after ${row.timeoutMs}ms`))
    })
  })
  return { success: true, latencyMs: performance.now() - started, error: null }
}

async function checkDns(row: typeof syntheticMonitors.$inferSelect): Promise<CheckResult> {
  const host = row.target.replace(/^dns:\/\//, '')
  await assertTargetAllowed(host, row.authorizedPrivate)
  const started = performance.now()
  let records: string[] = []
  try {
    records = await dns.resolve4(host)
  } catch {
    records = []
  }
  if (!records.length) {
    try {
      records = await dns.resolve6(host)
    } catch {
      records = []
    }
  }
  const latencyMs = performance.now() - started
  if (!records.length) return { success: false, latencyMs, error: `No A/AAAA records for ${host}` }
  for (const address of records) {
    if (BLOCKED_ADDRESSES.has(address))
      throw new Error('DNS resolves to a blocked metadata address')
    if (isPrivateAddress(address) && !row.authorizedPrivate) {
      return {
        success: false,
        latencyMs,
        error: 'Resolves to a private address; enable authorized private checks',
      }
    }
  }
  if (row.expectedResult && !records.includes(row.expectedResult)) {
    return { success: false, latencyMs, error: `Expected record ${row.expectedResult} not found` }
  }
  return { success: true, latencyMs, error: null }
}

async function checkTls(row: typeof syntheticMonitors.$inferSelect): Promise<CheckResult> {
  const target = row.target.replace(/^tls:\/\//, '').replace(/^https:\/\//, '')
  const parsed = parseHostPort(target, 443)
  await assertTargetAllowed(parsed.host, row.authorizedPrivate)
  const started = performance.now()
  const expiresAt = await certificateExpiry(parsed.host, parsed.port, row.timeoutMs)
  const latencyMs = performance.now() - started
  if (!expiresAt) return { success: false, latencyMs, error: 'Could not read TLS certificate' }
  const days = (expiresAt - Date.now()) / 86_400_000
  if (days <= 0)
    return {
      success: false,
      latencyMs,
      tlsExpiresAt: expiresAt,
      error: 'TLS certificate has expired',
    }
  if (row.expectedResult) {
    const expectedDays = Number(row.expectedResult)
    if (Number.isFinite(expectedDays) && days < expectedDays) {
      return {
        success: false,
        latencyMs,
        tlsExpiresAt: expiresAt,
        error: `Certificate expires in ${Math.floor(days)} days (minimum ${expectedDays})`,
      }
    }
  }
  return { success: true, latencyMs, tlsExpiresAt: expiresAt, error: null }
}

function parseHostPort(value: string, defaultPort: number): { host: string; port: number } {
  if (value.startsWith('[')) {
    const end = value.indexOf(']')
    const host = value.slice(1, end)
    const port = value.slice(end + 1).replace(/^:/, '')
    return { host, port: port ? Number(port) : defaultPort }
  }
  const lastColon = value.lastIndexOf(':')
  if (lastColon > 0 && value.indexOf(':') === lastColon) {
    return { host: value.slice(0, lastColon), port: Number(value.slice(lastColon + 1)) }
  }
  return { host: value, port: defaultPort }
}

function certificateExpiry(host: string, port: number, timeoutMs = 8_000): Promise<number | null> {
  return new Promise((resolve) => {
    let settled = false
    const done = (value: number | null) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(value)
    }
    const socket = tls.connect(
      { host, port, servername: net.isIP(host) ? undefined : host, rejectUnauthorized: false },
      () => {
        const cert = socket.getPeerCertificate()
        if (!cert.valid_to) {
          done(null)
          return
        }
        const expires = Date.parse(cert.valid_to)
        done(Number.isFinite(expires) ? expires : null)
      },
    )
    socket.setTimeout(timeoutMs, () => done(null))
    socket.once('error', () => done(null))
  })
}

export async function assertTargetAllowed(host: string, authorizedPrivate: boolean): Promise<void> {
  const normalized = host.toLowerCase()
  if (BLOCKED_ADDRESSES.has(normalized)) throw new Error('Target is a protected metadata endpoint')
  let addresses: string[] = []
  if (net.isIP(normalized)) {
    addresses = [normalized]
  } else {
    try {
      addresses = (await dns.lookup(normalized, { all: true })).map((entry) => entry.address)
    } catch (error) {
      throw new Error(
        `Target could not be resolved: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  if (!addresses.length) throw new Error('Target did not resolve to any address')
  for (const address of addresses) {
    if (BLOCKED_ADDRESSES.has(address))
      throw new Error('Target resolves to a protected metadata endpoint')
    if (isPrivateAddress(address) && !authorizedPrivate) {
      throw new Error('Target resolves to a private address; enable authorized private checks')
    }
  }
}

function validateInput(input: MonitorInput): void {
  if (!input.name?.trim()) throw new Error('Monitor name is required')
  if (!['http', 'https', 'tcp', 'dns', 'tls'].includes(input.type))
    throw new Error('Invalid monitor type')
  if (!input.target?.trim()) throw new Error('Monitor target is required')
  if (
    input.intervalSeconds !== undefined &&
    (input.intervalSeconds < 10 || input.intervalSeconds > 3600)
  ) {
    throw new Error('Interval must be between 10 and 3600 seconds')
  }
  if (input.timeoutMs !== undefined && (input.timeoutMs < 1000 || input.timeoutMs > 30_000)) {
    throw new Error('Timeout must be between 1000 and 30000 ms')
  }
  if (input.type === 'tcp' || input.type === 'tls') {
    const target = input.target.replace(/^(tcp|tls):\/\//, '')
    const parsed = parseHostPort(target, input.type === 'tls' ? 443 : 0)
    if (!parsed.host || !Number.isInteger(parsed.port) || parsed.port <= 0 || parsed.port > 65535) {
      throw new Error('TCP/TLS target must be host:port')
    }
  }
  if (input.type === 'http' || input.type === 'https') {
    try {
      new URL(input.target.includes('://') ? input.target : `${input.type}://${input.target}`)
    } catch {
      throw new Error('Invalid HTTP monitor URL')
    }
  }
}

export function mapMonitor(row: typeof syntheticMonitors.$inferSelect): SyntheticMonitorDTO {
  return {
    id: row.id,
    name: row.name,
    type: row.type as SyntheticMonitorDTO['type'],
    target: row.target,
    machineId: row.machineId,
    intervalSeconds: row.intervalSeconds,
    timeoutMs: row.timeoutMs,
    expectedStatus: row.expectedStatus,
    expectedResult: row.expectedResult,
    failureThreshold: row.failureThreshold,
    recoveryThreshold: row.recoveryThreshold,
    maintenance: row.maintenance,
    enabled: row.enabled,
    authorizedPrivate: row.authorizedPrivate,
    status: row.status as SyntheticMonitorDTO['status'],
    lastCheckedAt: row.lastCheckedAt,
    lastLatencyMs: row.lastLatencyMs,
    lastError: row.lastError,
    tlsExpiresAt: row.tlsExpiresAt,
    consecutiveFailures: row.consecutiveFailures,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export type { MonitorCheckDTO, SyntheticMonitorDTO }
