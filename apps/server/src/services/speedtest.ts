import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'
import type { AppDatabase } from '@monitoring/database'
import { machines, speedTests } from '@monitoring/database'
import type {
  SpeedtestDTO,
  SpeedtestMode,
  SpeedtestPhase,
  SpeedtestPoint,
  SpeedtestProgressMessage,
  SpeedtestProviderId,
  SpeedtestStatus,
  SpeedtestTargetKind,
} from '@monitoring/protocol'
import {
  DEFAULT_SPEEDTEST_PROVIDER_ID,
  isSpeedtestActiveStatus,
  isSpeedtestTerminalPhase,
  SPEEDTEST_DURATION_MAX_SECONDS,
  SPEEDTEST_DURATION_MIN_SECONDS,
  speedtestProvider,
  speedtestTargetLabel,
} from '@monitoring/protocol'
import { and, desc, eq, inArray, lt } from 'drizzle-orm'
import type { AppConfig } from '../config.ts'
import type { EventBus } from '../events.ts'
import type { Logger } from '../logger.ts'
import type { AgentCommandService } from './agent-commands.ts'

const ACTIVE_STATUSES = ['queued', 'running', 'cancel_requested'] as const
const MAX_POINTS = 600
const MAX_TARGET_HOST_LENGTH = 253

type TransferKind = 'latency' | 'download' | 'upload'

interface TransferTicket {
  testId: string
  machineId: string
  token: string
  expiresAt: number
  remaining: Record<TransferKind, number>
}

interface LiveState {
  phase: SpeedtestPhase
  progress: number
  currentMbps: number | null
  latencyMs: number | null
  jitterMs: number | null
  downloadMbps: number | null
  uploadMbps: number | null
  bytes: number
  elapsedMs: number
  points: SpeedtestPoint[]
  updatedAt: number
}

export interface SpeedtestStartOptions {
  provider?: string
  host?: string
  port?: number
  durationSeconds?: number
  mode?: string
}

interface ResolvedTarget {
  mode: SpeedtestMode
  provider: SpeedtestProviderId
  host: string
  port: number
  durationSeconds: number
  targetKind: SpeedtestTargetKind
  target: string
  timeoutMs: number
  /** Present for the legacy self-hosted HTTP transfer mode. */
  base?: string
}

export class SpeedtestError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 422 | 429 | 500 | 503 = 400,
  ) {
    super(message)
    this.name = 'SpeedtestError'
  }
}

/**
 * Owns manual speedtests: durable result rows, live progress relayed to
 * dashboards, external iperf3 target validation, and the legacy self-hosted
 * HTTP transfer path.
 *
 * By default the source machine's Go agent measures the path to an external
 * iperf3 server (Scaleway Vitry). The monitoring-server HTTP path remains
 * available only when a caller explicitly asks for `mode: "http"`.
 */
export class SpeedtestService {
  private readonly tickets = new Map<string, TransferTicket>()
  private readonly live = new Map<string, LiveState>()
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(
    private readonly db: AppDatabase,
    private readonly config: AppConfig,
    private readonly commands: AgentCommandService,
    private readonly bus: EventBus,
    private readonly logger: Logger,
  ) {
    this.commands.onComplete((completion) => this.onCommandComplete(completion))
  }

  startWorker(): void {
    if (this.timer) return
    this.expireStale()
    this.timer = setInterval(() => this.expireStale(), 5_000)
    this.timer.unref?.()
  }

  stopWorker(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  begin(input: { machineId: string; actor: string } & SpeedtestStartOptions): SpeedtestDTO {
    if (!this.config.speedtestEnabled) {
      throw new SpeedtestError('speedtest_disabled', 'Speedtests are disabled on this server', 503)
    }
    const machine = this.requireMachine(input.machineId)
    if (!machine.monitoringEnabled) {
      throw new SpeedtestError('monitoring_disabled', 'Machine monitoring is disabled', 422)
    }
    if (machine.status !== 'online' && machine.status !== 'degraded') {
      throw new SpeedtestError('agent_offline', 'The agent must be online to run a speedtest', 422)
    }
    if (!machine.capabilities.includes('speedtest')) {
      throw new SpeedtestError(
        'unsupported_agent',
        'This agent does not advertise the speedtest capability. Update the agent to a build with speedtest support.',
        422,
      )
    }
    this.expireStale()
    const now = Date.now()
    const active = this.db
      .select({ id: speedTests.id })
      .from(speedTests)
      .where(
        and(
          eq(speedTests.machineId, input.machineId),
          inArray(speedTests.status, [...ACTIVE_STATUSES]),
        ),
      )
      .get()
    if (active) {
      throw new SpeedtestError(
        'speedtest_active',
        'A speedtest is already running on this machine',
        409,
      )
    }

    const target = this.resolveTarget(input)
    const id = randomUUID()
    const expiresAt = now + target.timeoutMs + 10_000
    let ticket: TransferTicket | null = null
    let payload: Record<string, unknown>
    if (target.mode === 'http') {
      const base = target.base ?? this.transferBase()
      const token = randomBytes(24).toString('base64url')
      const at = (kind: string) =>
        `${base}/speedtest/${kind}?test=${encodeURIComponent(id)}&token=${encodeURIComponent(token)}`
      ticket = {
        testId: id,
        machineId: input.machineId,
        token,
        expiresAt,
        remaining: {
          latency: this.config.speedtestLatencyProbes + 4,
          download: 2,
          upload: 2,
        },
      }
      this.tickets.set(id, ticket)
      payload = {
        testId: id,
        mode: 'http',
        latencyUrl: at('latency'),
        downloadUrl: at('download'),
        uploadUrl: at('upload'),
        latencyProbes: this.config.speedtestLatencyProbes,
        downloadDurationMs: this.config.speedtestDownloadDurationMs,
        uploadDurationMs: this.config.speedtestUploadDurationMs,
        maxDownloadBytes: this.config.speedtestMaxDownloadBytes,
        maxUploadBytes: this.config.speedtestMaxUploadBytes,
        totalTimeoutMs: target.timeoutMs,
        target: target.target,
      }
    } else {
      payload = {
        testId: id,
        mode: 'iperf3',
        targetHost: target.host,
        targetPort: target.port,
        durationSeconds: target.durationSeconds,
        latencyProbes: this.config.speedtestLatencyProbes,
        totalTimeoutMs: target.timeoutMs,
        target: target.target,
      }
    }

    try {
      this.db.transaction((tx) => {
        const conflict = tx
          .select({ id: speedTests.id })
          .from(speedTests)
          .where(
            and(
              eq(speedTests.machineId, input.machineId),
              inArray(speedTests.status, [...ACTIVE_STATUSES]),
            ),
          )
          .get()
        if (conflict) {
          throw new SpeedtestError(
            'speedtest_active',
            'A speedtest is already running on this machine',
            409,
          )
        }
        tx.insert(speedTests)
          .values({
            id,
            machineId: input.machineId,
            commandId: id,
            status: 'queued',
            phase: 'queued',
            target: target.target,
            targetKind: target.targetKind,
            provider: target.provider,
            targetHost: target.host,
            targetPort: target.port,
            durationSeconds: target.durationSeconds,
            mode: target.mode,
            requestedBy: input.actor,
            createdAt: now,
            expiresAt,
            updatedAt: now,
          })
          .run()
      })
      this.commands.enqueue({
        id,
        machineId: input.machineId,
        kind: 'speedtest_start',
        payload,
        expiresAt,
      })
      void this.commands.dispatch()
    } catch (error) {
      if (ticket) this.tickets.delete(id)
      this.db.delete(speedTests).where(eq(speedTests.id, id)).run()
      throw error
    }
    const row = this.requireTest(id)
    this.live.set(id, {
      phase: 'queued',
      progress: 0,
      currentMbps: null,
      latencyMs: null,
      jitterMs: null,
      downloadMbps: null,
      uploadMbps: null,
      bytes: 0,
      elapsedMs: 0,
      points: [],
      updatedAt: now,
    })
    this.logger.info('speedtest.started', {
      testId: id,
      machineId: input.machineId,
      mode: target.mode,
      provider: target.provider,
      target: target.target,
      requestedBy: input.actor,
    })
    const dto = this.toDto(row)
    this.bus.emit('speedtest.updated', { test: dto })
    return dto
  }

  cancel(machineId: string, testId: string, actor: string): SpeedtestDTO {
    const row = this.db
      .select()
      .from(speedTests)
      .where(and(eq(speedTests.id, testId), eq(speedTests.machineId, machineId)))
      .get()
    if (!row) throw new SpeedtestError('speedtest_not_found', 'Speedtest not found', 404)
    if (!isSpeedtestActiveStatus(row.status)) {
      throw new SpeedtestError('speedtest_finished', 'This speedtest already finished', 409)
    }
    const now = Date.now()
    this.db
      .update(speedTests)
      .set({ status: 'cancel_requested', phase: 'cancel_requested', updatedAt: now })
      .where(eq(speedTests.id, testId))
      .run()
    this.commands.enqueue({
      machineId,
      kind: 'speedtest_cancel',
      payload: { testId },
      expiresAt: now + 10_000,
    })
    void this.commands.dispatch()
    this.logger.info('speedtest.cancel_requested', { testId, machineId, requestedBy: actor })
    const updated = this.requireTest(testId)
    const dto = this.toDto(updated)
    this.bus.emit('speedtest.updated', { test: dto })
    return dto
  }

  recent(machineId: string, limit = 20): SpeedtestDTO[] {
    this.requireMachine(machineId)
    const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(Math.trunc(limit), 100)) : 20
    const rows = this.db
      .select()
      .from(speedTests)
      .where(eq(speedTests.machineId, machineId))
      .orderBy(desc(speedTests.createdAt))
      .limit(safeLimit)
      .all()
    return rows.map((row) => this.toDto(row))
  }

  get(testId: string): SpeedtestDTO {
    return this.toDto(this.requireTest(testId))
  }

  /**
   * Called from the authenticated agent WebSocket. Returns true when the message
   * belongs to a known test, regardless of whether it changed state.
   */
  ingest(machineId: string, message: SpeedtestProgressMessage): boolean {
    const row = this.db
      .select()
      .from(speedTests)
      .where(and(eq(speedTests.id, message.testId), eq(speedTests.machineId, machineId)))
      .get()
    if (!row) return false
    if (!isSpeedtestActiveStatus(row.status)) return true
    if (message.observedAt > Date.now() + 120_000) return true

    if (
      message.phase === 'complete' ||
      message.phase === 'failed' ||
      message.phase === 'cancelled' ||
      message.phase === 'timed_out'
    ) {
      this.finalize(row, {
        status: terminalStatus(message.phase),
        phase: message.phase,
        latencyMs: message.latencyMs,
        jitterMs: message.jitterMs,
        downloadMbps: message.downloadMbps,
        uploadMbps: message.uploadMbps,
        bytes: message.bytes,
        error: message.error,
      })
      return true
    }

    const now = Date.now()
    const state = this.live.get(message.testId) ?? {
      phase: message.phase,
      progress: 0,
      currentMbps: null,
      latencyMs: null,
      jitterMs: null,
      downloadMbps: null,
      uploadMbps: null,
      bytes: 0,
      elapsedMs: 0,
      points: [],
      updatedAt: now,
    }
    state.phase = message.phase
    state.progress = message.progress
    state.currentMbps = message.currentMbps
    state.latencyMs = message.latencyMs ?? state.latencyMs
    state.jitterMs = message.jitterMs ?? state.jitterMs
    state.downloadMbps = message.downloadMbps ?? state.downloadMbps
    state.uploadMbps = message.uploadMbps ?? state.uploadMbps
    state.bytes = Math.max(state.bytes, message.bytes)
    state.elapsedMs = message.elapsedMs
    state.updatedAt = now
    if (message.currentMbps !== null) {
      state.points.push({
        t: message.observedAt,
        mbps: message.currentMbps,
        phase: message.phase,
      })
      if (state.points.length > MAX_POINTS) state.points.splice(0, state.points.length - MAX_POINTS)
    }
    this.live.set(message.testId, state)

    const wasQueued = row.status === 'queued'
    const nextStatus: SpeedtestStatus =
      row.status === 'cancel_requested' ? 'cancel_requested' : 'running'
    if (wasQueued || row.phase !== message.phase) {
      this.db
        .update(speedTests)
        .set({
          status: nextStatus,
          phase: message.phase,
          startedAt: row.startedAt ?? message.observedAt,
          updatedAt: now,
        })
        .where(eq(speedTests.id, message.testId))
        .run()
    }
    const updated = this.requireTest(message.testId)
    this.bus.emit('speedtest.updated', { test: this.toDto(updated) })
    return true
  }

  /**
   * Validates a one-time transfer ticket. The token is issued to a single test
   * and expires with it, so the public transfer endpoints cannot be used as an
   * open relay.
   */
  authorizeTransfer(
    testId: string,
    token: string,
    kind: TransferKind,
  ):
    | { ok: true; durationMs: number; maxBytes: number }
    | { ok: false; reason: 'not_found' | 'expired' | 'exhausted' } {
    const ticket = this.tickets.get(testId)
    if (!ticket || !tokensMatch(ticket.token, token)) return { ok: false, reason: 'not_found' }
    if (ticket.expiresAt <= Date.now()) {
      this.tickets.delete(testId)
      return { ok: false, reason: 'expired' }
    }
    if (ticket.remaining[kind] <= 0) return { ok: false, reason: 'exhausted' }
    ticket.remaining[kind] -= 1
    return {
      ok: true,
      durationMs:
        kind === 'upload'
          ? this.config.speedtestUploadDurationMs
          : kind === 'download'
            ? this.config.speedtestDownloadDurationMs
            : 1_000,
      maxBytes:
        kind === 'upload'
          ? this.config.speedtestMaxUploadBytes
          : kind === 'download'
            ? this.config.speedtestMaxDownloadBytes
            : 4_096,
    }
  }

  expireStale(): number {
    const now = Date.now()
    const rows = this.db
      .select()
      .from(speedTests)
      .where(and(inArray(speedTests.status, [...ACTIVE_STATUSES]), lt(speedTests.expiresAt, now)))
      .all()
    for (const row of rows) {
      const cancelled = row.status === 'cancel_requested'
      this.finalize(row, {
        status: cancelled ? 'cancelled' : 'timed_out',
        phase: cancelled ? 'cancelled' : 'timed_out',
        error: cancelled ? 'Cancellation timed out' : 'Speedtest exceeded its deadline',
      })
    }
    for (const [testId, ticket] of this.tickets) {
      if (ticket.expiresAt <= now) this.tickets.delete(testId)
    }
    return rows.length
  }

  private resolveTarget(input: SpeedtestStartOptions): ResolvedTarget {
    const mode = input.mode ?? 'iperf3'
    if (mode !== 'iperf3' && mode !== 'http') {
      throw new SpeedtestError('invalid_mode', 'Speedtest mode must be "iperf3" or "http"', 422)
    }
    const durationSeconds = input.durationSeconds ?? this.config.speedtestDefaultDurationSeconds
    if (
      !Number.isInteger(durationSeconds) ||
      durationSeconds < SPEEDTEST_DURATION_MIN_SECONDS ||
      durationSeconds > SPEEDTEST_DURATION_MAX_SECONDS
    ) {
      throw new SpeedtestError(
        'invalid_duration',
        `Test duration must be a whole number between ${SPEEDTEST_DURATION_MIN_SECONDS} and ${SPEEDTEST_DURATION_MAX_SECONDS} seconds`,
        422,
      )
    }
    if (mode === 'http') return this.resolveHttpTarget(durationSeconds)

    const providerId = input.provider ?? DEFAULT_SPEEDTEST_PROVIDER_ID
    if (providerId === 'monitoring-server') {
      throw new SpeedtestError(
        'invalid_provider',
        'The monitoring server is only available with the legacy HTTP mode',
        422,
      )
    }
    if (providerId === 'custom') {
      const host = input.host?.trim() ?? ''
      if (!validHost(host)) {
        throw new SpeedtestError(
          'invalid_target',
          'Custom target requires a valid hostname or IP address',
          422,
        )
      }
      const port = input.port
      if (!validPort(port)) {
        throw new SpeedtestError(
          'invalid_target',
          'Custom target requires a TCP port between 1 and 65535',
          422,
        )
      }
      return {
        mode,
        provider: 'custom',
        host,
        port,
        durationSeconds,
        targetKind: 'custom',
        target: speedtestTargetLabel('custom', host, port),
        timeoutMs: this.iperf3Timeout(durationSeconds),
      }
    }

    const provider = speedtestProvider(providerId)
    if (!provider) {
      throw new SpeedtestError('invalid_provider', 'Unknown speedtest provider', 422)
    }
    const port = input.port ?? provider.defaultPort
    if (
      !validPort(port) ||
      port < provider.portMin ||
      port > provider.portMax ||
      !Number.isInteger(port)
    ) {
      const range =
        provider.portMin === provider.portMax
          ? String(provider.portMin)
          : `${provider.portMin}–${provider.portMax}`
      throw new SpeedtestError(
        'invalid_port',
        `${provider.displayName} supports TCP ports ${range}`,
        422,
      )
    }
    if (input.host && input.host.trim().toLowerCase() !== provider.host.toLowerCase()) {
      throw new SpeedtestError(
        'invalid_target',
        'Select the custom provider to target a different hostname',
        422,
      )
    }
    return {
      mode,
      provider: provider.id as SpeedtestProviderId,
      host: provider.host,
      port,
      durationSeconds,
      targetKind: 'external-iperf3',
      target: speedtestTargetLabel(provider.id, provider.host, port),
      timeoutMs: this.iperf3Timeout(durationSeconds),
    }
  }

  private resolveHttpTarget(durationSeconds: number): ResolvedTarget {
    const base = this.transferBase()
    const parsed = new URL(base)
    const baseHost = parsed.host
    const knownHosts = new Set(
      [this.config.appUrl, this.config.agentPublicUrl]
        .map((value) => {
          try {
            return new URL(value).host
          } catch {
            return ''
          }
        })
        .filter(Boolean),
    )
    const monitoringServer = knownHosts.has(baseHost)
    const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80
    return {
      mode: 'http',
      provider: monitoringServer ? 'monitoring-server' : 'custom',
      host: parsed.hostname,
      port,
      durationSeconds,
      targetKind: monitoringServer ? 'monitoring-server' : 'custom',
      target: monitoringServer
        ? 'Monitoring server (agent ↔ server path)'
        : `Custom transfer endpoint (${baseHost})`,
      timeoutMs: this.config.speedtestTimeoutMs,
      base,
    }
  }

  private iperf3Timeout(durationSeconds: number): number {
    // Two transfer directions plus the worst-case TCP latency probe budget,
    // bounded for the agent's 180 s maximum.
    const latencyBudget = this.config.speedtestLatencyProbes * 5_000
    return Math.min(
      180_000,
      Math.max(this.config.speedtestTimeoutMs, 10_000 + durationSeconds * 2_000 + latencyBudget),
    )
  }

  private onCommandComplete(input: {
    machineId: string
    requestId: string
    kind: string
    payload: Record<string, unknown>
    ok: boolean
    result: Record<string, unknown> | null
    error: string | null
  }): void {
    if (input.kind === 'speedtest_cancel') {
      const testId = typeof input.payload.testId === 'string' ? input.payload.testId : null
      if (!testId) return
      const row = this.db
        .select()
        .from(speedTests)
        .where(and(eq(speedTests.id, testId), eq(speedTests.machineId, input.machineId)))
        .get()
      if (!row || !isSpeedtestActiveStatus(row.status)) return
      const state = this.live.get(testId)
      this.finalize(row, {
        status: 'cancelled',
        phase: 'cancelled',
        latencyMs: state?.latencyMs ?? row.latencyMs,
        jitterMs: state?.jitterMs ?? row.jitterMs,
        downloadMbps: state?.downloadMbps ?? row.downloadMbps,
        uploadMbps: state?.uploadMbps ?? row.uploadMbps,
        bytes: state?.bytes ?? row.bytesTransferred,
        error: input.ok ? 'Cancelled by administrator' : (input.error ?? 'Cancellation failed'),
      })
      return
    }
    if (input.kind !== 'speedtest_start') return
    const row = this.db
      .select()
      .from(speedTests)
      .where(and(eq(speedTests.id, input.requestId), eq(speedTests.machineId, input.machineId)))
      .get()
    if (!row || !isSpeedtestActiveStatus(row.status)) return
    const result = input.result
    const resultStatus = result && typeof result.status === 'string' ? result.status : null
    if (input.ok && resultStatus && isSpeedtestTerminalPhase(resultStatus)) {
      this.finalize(row, {
        status: terminalStatus(resultStatus),
        phase: resultStatus as SpeedtestPhase,
        latencyMs: numberOrNull(result?.latencyMs),
        jitterMs: numberOrNull(result?.jitterMs),
        downloadMbps: numberOrNull(result?.downloadMbps),
        uploadMbps: numberOrNull(result?.uploadMbps),
        bytes: numberOrNull(result?.bytes) ?? row.bytesTransferred,
        error: result?.error ? String(result.error) : null,
      })
      return
    }
    const state = this.live.get(input.requestId)
    const timedOut = /deadline|expired|timeout|timed out/i.test(input.error ?? '')
    this.finalize(row, {
      status: timedOut ? 'timed_out' : row.status === 'cancel_requested' ? 'cancelled' : 'failed',
      phase: timedOut ? 'timed_out' : row.status === 'cancel_requested' ? 'cancelled' : 'failed',
      latencyMs: state?.latencyMs ?? row.latencyMs,
      jitterMs: state?.jitterMs ?? row.jitterMs,
      downloadMbps: state?.downloadMbps ?? row.downloadMbps,
      uploadMbps: state?.uploadMbps ?? row.uploadMbps,
      bytes: state?.bytes ?? row.bytesTransferred,
      error: input.error ?? 'Agent completed the command without a final speedtest report',
    })
  }

  private finalize(
    row: typeof speedTests.$inferSelect,
    input: {
      status: SpeedtestStatus
      phase: SpeedtestPhase
      latencyMs?: number | null
      jitterMs?: number | null
      downloadMbps?: number | null
      uploadMbps?: number | null
      bytes?: number | null
      error?: string | null
    },
  ): void {
    const state = this.live.get(row.id)
    const now = Date.now()
    const points = state?.points ?? []
    const latencyMs = input.latencyMs ?? state?.latencyMs ?? row.latencyMs
    const jitterMs = input.jitterMs ?? state?.jitterMs ?? row.jitterMs
    const downloadMbps = input.downloadMbps ?? state?.downloadMbps ?? row.downloadMbps
    const uploadMbps = input.uploadMbps ?? state?.uploadMbps ?? row.uploadMbps
    const bytes = Math.max(input.bytes ?? 0, state?.bytes ?? 0, row.bytesTransferred)
    this.db
      .update(speedTests)
      .set({
        status: input.status,
        phase: input.phase,
        latencyMs,
        jitterMs,
        downloadMbps,
        uploadMbps,
        bytesTransferred: bytes,
        error: input.error ? input.error.slice(0, 500) : null,
        samples: points,
        startedAt: row.startedAt ?? state?.updatedAt ?? now,
        finishedAt: now,
        updatedAt: now,
      })
      .where(eq(speedTests.id, row.id))
      .run()
    this.tickets.delete(row.id)
    this.live.delete(row.id)
    this.logger.info('speedtest.finished', {
      testId: row.id,
      machineId: row.machineId,
      status: input.status,
      downloadMbps,
      uploadMbps,
      latencyMs,
    })
    this.bus.emit('speedtest.updated', { test: this.get(row.id) })
  }

  private toDto(row: typeof speedTests.$inferSelect): SpeedtestDTO {
    const state = this.live.get(row.id)
    const active = isSpeedtestActiveStatus(row.status)
    return {
      id: row.id,
      machineId: row.machineId,
      status: row.status as SpeedtestDTO['status'],
      phase: (state?.phase ?? row.phase) as SpeedtestPhase,
      progress:
        state?.progress ??
        (isSpeedtestTerminalPhase(row.phase) ? 1 : row.phase === 'queued' ? 0 : 0.01),
      target: row.target,
      targetKind: row.targetKind as SpeedtestDTO['targetKind'],
      provider: row.provider as SpeedtestDTO['provider'],
      targetHost: row.targetHost,
      targetPort: row.targetPort,
      durationSeconds: row.durationSeconds,
      mode: row.mode as SpeedtestDTO['mode'],
      requestedBy: row.requestedBy,
      createdAt: row.createdAt,
      startedAt: row.startedAt,
      finishedAt: row.finishedAt,
      expiresAt: row.expiresAt,
      latencyMs: state?.latencyMs ?? row.latencyMs,
      jitterMs: state?.jitterMs ?? row.jitterMs,
      downloadMbps: state?.downloadMbps ?? row.downloadMbps,
      uploadMbps: state?.uploadMbps ?? row.uploadMbps,
      bytesTransferred: Math.max(state?.bytes ?? 0, row.bytesTransferred),
      error: row.error,
      points: state?.points ?? (row.samples as SpeedtestPoint[]),
      limits: {
        downloadDurationMs: this.config.speedtestDownloadDurationMs,
        uploadDurationMs: this.config.speedtestUploadDurationMs,
        maxDownloadBytes: this.config.speedtestMaxDownloadBytes,
        maxUploadBytes: this.config.speedtestMaxUploadBytes,
        totalTimeoutMs:
          row.mode === 'iperf3'
            ? this.iperf3Timeout(row.durationSeconds)
            : this.config.speedtestTimeoutMs,
        latencyProbes: this.config.speedtestLatencyProbes,
        defaultDurationSeconds: this.config.speedtestDefaultDurationSeconds,
      },
      live: active,
    }
  }

  private transferBase(): string {
    const base = this.config.speedtestBaseUrl.replace(/\/+$/, '')
    try {
      const parsed = new URL(base)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('protocol')
      return base
    } catch {
      throw new SpeedtestError(
        'invalid_target',
        'SPEEDTEST_BASE_URL must be an absolute http(s) URL',
        500,
      )
    }
  }

  private requireMachine(id: string) {
    const row = this.db.select().from(machines).where(eq(machines.id, id)).get()
    if (!row) throw new SpeedtestError('machine_not_found', 'Machine not found', 404)
    return row
  }

  private requireTest(id: string) {
    const row = this.db.select().from(speedTests).where(eq(speedTests.id, id)).get()
    if (!row) throw new SpeedtestError('speedtest_not_found', 'Speedtest not found', 404)
    return row
  }
}

function terminalStatus(phase: string): SpeedtestStatus {
  if (phase === 'complete') return 'completed'
  if (phase === 'cancelled') return 'cancelled'
  if (phase === 'timed_out') return 'timed_out'
  return 'failed'
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function tokensMatch(expected: string, provided: string): boolean {
  const left = Buffer.from(expected)
  const right = Buffer.from(provided)
  return left.length === right.length && timingSafeEqual(left, right)
}

function validPort(port: number | undefined): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535
}

function validHost(host: string): boolean {
  if (!host || host.length > MAX_TARGET_HOST_LENGTH) return false
  if (host !== host.trim() || /\s/.test(host)) return false
  if (isIP(host)) return true
  if (host.startsWith('-') || host.endsWith('.')) return false
  return host.split('.').every((label) => {
    if (!label || label.length > 63) return false
    if (label.startsWith('-') || label.endsWith('-')) return false
    return /^[a-zA-Z0-9-]+$/.test(label)
  })
}
