import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { AppDatabase } from '@monitoring/database'
import { agentCommands, machines, speedTests } from '@monitoring/database'
import type {
  SpeedtestAttempt,
  SpeedtestConfigSnapshot,
  SpeedtestDirectionMode,
  SpeedtestDTO,
  SpeedtestErrorCode,
  SpeedtestIpVersion,
  SpeedtestLaunchOverrides,
  SpeedtestMode,
  SpeedtestPhase,
  SpeedtestPoint,
  SpeedtestPortStrategy,
  SpeedtestPreviewDTO,
  SpeedtestProgressMessage,
  SpeedtestSelectionStrategy,
  SpeedtestServerCandidate,
  SpeedtestServerFallbackEvent,
  SpeedtestSettingsDTO,
  SpeedtestStatus,
  SpeedtestTargetKind,
  SpeedtestTransport,
} from '@monitoring/protocol'
import {
  DEFAULT_SPEEDTEST_SETTINGS,
  isSpeedtestActiveStatus,
  isSpeedtestErrorCode,
  isSpeedtestTerminalPhase,
  parsePortExpression,
  SPEEDTEST_RETRYABLE_PORT_CODES,
  speedtestTargetLabel,
} from '@monitoring/protocol'
import { and, desc, eq, inArray, lt } from 'drizzle-orm'
import type { AppConfig } from '../config.ts'
import type { EventBus } from '../events.ts'
import type { Logger } from '../logger.ts'
import type { AgentCommandService } from './agent-commands.ts'
import { SpeedtestError } from './speedtest-errors.ts'
import type {
  EffectiveSpeedtestConfig,
  SpeedtestSettingsService,
  SpeedtestTrafficEstimate,
} from './speedtest-settings.ts'
import { checkTargetHostSyntax } from './speedtest-validation.ts'

const ACTIVE_STATUSES = ['queued', 'running', 'cancel_requested'] as const
const MAX_POINTS = 600
const MAX_ATTEMPTS = 100
const MAX_FALLBACKS = 50
const NEW_AGENT_CAPABILITY = 'speedtest-fallback'
const MAX_IPERF3_TIMEOUT_MS = 420_000
const HTTP_ESTIMATED_MULTIPLIER = 1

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
  serverId: string | null
  serverName: string | null
  serverHost: string | null
  resolvedIp: string | null
  transport: SpeedtestTransport | null
  currentPort: number | null
  downloadPort: number | null
  uploadPort: number | null
  effectiveStreams: number | null
  actualDownloadDurationMs: number | null
  actualUploadDurationMs: number | null
  attempt: number | null
  maxAttempts: number | null
  endpoint: string | null
  selectionMs: number | null
  errorCode: SpeedtestErrorCode | null
  attempts: SpeedtestAttempt[]
  serverFallbacks: SpeedtestServerFallbackEvent[]
}

export interface SpeedtestStartOptions {
  provider?: string
  host?: string
  port?: number
  portExpression?: string
  durationSeconds?: number
  mode?: string
  transport?: SpeedtestTransport
  serverSelection?: SpeedtestSelectionStrategy
  preferredServerId?: string
  serverId?: string
  direction?: SpeedtestDirectionMode
  downloadDurationSeconds?: number
  uploadDurationSeconds?: number
  warmupSeconds?: number
  streams?: number
  reportingIntervalMs?: number
  ipVersion?: SpeedtestIpVersion
  interfaceName?: string | null
  connectionTimeoutMs?: number
  confirmHighBandwidth?: boolean
}

interface ResolvedTarget {
  mode: SpeedtestMode
  provider: string
  targetKind: SpeedtestTargetKind
  effective: EffectiveSpeedtestConfig
  settings: SpeedtestSettingsDTO
  candidates: SpeedtestServerCandidate[]
  primary: SpeedtestServerCandidate | null
  host: string
  port: number
  portExpression: string | null
  durationSeconds: number
  timeoutMs: number
  estimate: SpeedtestTrafficEstimate
  snapshot: SpeedtestConfigSnapshot
  /** Present for the legacy self-hosted HTTP transfer mode. */
  base?: string
}

/**
 * Owns manual speedtests: durable result rows, live progress relayed to
 * dashboards, centralized settings, the external server registry, external
 * iperf3 orchestration and the legacy self-hosted HTTP transfer path.
 *
 * Server and port fallback happen inside the Go agent so the server receives
 * only progress and the final result, never raw traffic. Agents that predate
 * the fallback protocol receive the legacy single-target payload.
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
    private readonly settingsService: SpeedtestSettingsService,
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

  preview(machineId: string, input: SpeedtestStartOptions = {}): SpeedtestPreviewDTO {
    const machine = this.requireMachine(machineId)
    const target = this.buildTarget(machine, input, false)
    const highBandwidth = target.estimate.bytes > target.settings.highBandwidthThresholdBytes
    const exceedsMaximum = target.estimate.bytes > target.settings.maxEstimatedTrafficBytes
    return {
      machineId,
      provider:
        target.provider === 'internal-http'
          ? 'internal-http'
          : target.targetKind === 'custom'
            ? 'custom'
            : 'external-iperf3',
      settings: target.settings,
      transport: target.settings.transport,
      candidates: target.candidates,
      selectedServerId: target.primary?.serverId ?? null,
      estimatedTrafficBytes: target.estimate.bytes,
      estimatedMbps: target.estimate.mbps,
      highBandwidth,
      requiresConfirmation: highBandwidth,
      maxEstimatedTrafficBytes: target.settings.maxEstimatedTrafficBytes,
      canStart: !exceedsMaximum,
      reason: exceedsMaximum
        ? `Estimated traffic exceeds the configured maximum of ${target.settings.maxEstimatedTrafficBytes} bytes`
        : highBandwidth
          ? 'This is a high-bandwidth test and needs explicit confirmation'
          : null,
    }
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

    const target = this.buildTarget(machine, input)
    const id = randomUUID()
    const expiresAt = now + target.timeoutMs + 15_000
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
        target: target.portExpression ?? target.host,
      }
    } else {
      payload = this.buildIperf3Payload(
        id,
        target,
        machine.capabilities.includes(NEW_AGENT_CAPABILITY),
      )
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
            target: target.primary
              ? `${target.primary.name} · ${target.host}:${target.port}`
              : target.host,
            targetKind: target.targetKind,
            provider: target.provider,
            serverId: target.primary?.serverId ?? null,
            serverName: target.primary?.name ?? null,
            targetHost: target.host,
            targetPort: target.port,
            transport: target.settings.transport,
            durationSeconds: target.durationSeconds,
            downloadDurationSeconds: target.settings.downloadDurationSeconds,
            uploadDurationSeconds: target.settings.uploadDurationSeconds,
            requestedStreams: target.settings.streams,
            effectiveStreams: target.primary
              ? Math.min(
                  target.settings.streams,
                  target.primary.maxStreams ?? target.settings.maxStreams,
                )
              : null,
            portStrategy: target.mode === 'iperf3' ? target.settings.retry.portStrategy : null,
            mode: target.mode,
            requestedBy: input.actor,
            estimatedTrafficBytes: target.estimate.bytes,
            configSnapshot: target.snapshot as unknown as Record<string, unknown>,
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
      serverId: target.primary?.serverId ?? null,
      serverName: target.primary?.name ?? null,
      serverHost: target.primary?.host ?? target.host,
      resolvedIp: null,
      transport: target.settings.transport,
      currentPort: null,
      downloadPort: null,
      uploadPort: null,
      effectiveStreams: target.primary
        ? Math.min(target.settings.streams, target.primary.maxStreams ?? target.settings.maxStreams)
        : null,
      actualDownloadDurationMs: null,
      actualUploadDurationMs: null,
      attempt: null,
      maxAttempts: target.settings.retry.maxPortAttempts,
      endpoint: null,
      selectionMs: null,
      errorCode: null,
      attempts: [],
      serverFallbacks: [],
    })
    this.logger.info('speedtest.started', {
      testId: id,
      machineId: input.machineId,
      mode: target.mode,
      provider: target.provider,
      target: row.target,
      serverId: target.primary?.serverId ?? null,
      candidates: target.candidates.length,
      estimatedTrafficBytes: target.estimate.bytes,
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

  recentForServer(serverId: string, limit = 10): SpeedtestDTO[] {
    const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(Math.trunc(limit), 50)) : 10
    return this.db
      .select()
      .from(speedTests)
      .where(eq(speedTests.serverId, serverId))
      .orderBy(desc(speedTests.createdAt))
      .limit(safeLimit)
      .all()
      .map((row) => this.toDto(row))
  }

  get(testId: string): SpeedtestDTO {
    return this.toDto(this.requireTest(testId))
  }

  /**
   * Tests TCP reachability of a server from an agent. iperf3 availability is
   * still decided by an actual speedtest negotiation, not by this probe.
   */
  probeServer(input: { serverId: string; machineId: string; actor: string }): {
    commandId: string
    serverId: string
    machineId: string
    ports: number[]
  } {
    const machine = this.requireMachine(input.machineId)
    if (machine.status !== 'online' && machine.status !== 'degraded') {
      throw new SpeedtestError(
        'agent_offline',
        'The agent must be online to test connectivity',
        422,
      )
    }
    if (!machine.capabilities.includes('commands')) {
      throw new SpeedtestError('unsupported_agent', 'This agent does not accept commands', 422)
    }
    const server = this.settingsService.server(input.serverId)
    const settings = this.settingsService.global()
    const hostError = checkTargetHostSyntax(server.host, {
      allowPrivateTargets: settings.allowPrivateTargets,
      trustedPrivateCidrs: settings.trustedPrivateCidrs,
      classification: server.classification,
    })
    if (hostError) throw new SpeedtestError('invalid_target', hostError, 422)
    const ports = server.ports.slice(0, 10)
    if (!ports.length) {
      throw new SpeedtestError('invalid_port', 'This server has no validated ports', 422)
    }
    const commandId = randomUUID()
    this.commands.enqueue({
      id: commandId,
      machineId: input.machineId,
      kind: 'speedtest_probe',
      payload: {
        serverId: server.id,
        host: server.host,
        ports,
        timeoutMs: 5000,
      },
      expiresAt: Date.now() + 60_000,
    })
    void this.commands.dispatch()
    this.logger.info('speedtest.probe_requested', {
      commandId,
      serverId: server.id,
      machineId: input.machineId,
      requestedBy: input.actor,
    })
    return { commandId, serverId: server.id, machineId: input.machineId, ports }
  }

  probeResults(
    serverId: string,
    limit = 5,
  ): Array<{
    id: string
    machineId: string
    status: string
    result: Record<string, unknown> | null
    error: string | null
    createdAt: number
    completedAt: number | null
  }> {
    return this.db
      .select()
      .from(agentCommands)
      .where(eq(agentCommands.kind, 'speedtest_probe'))
      .orderBy(desc(agentCommands.createdAt))
      .limit(100)
      .all()
      .filter((row) => row.payload.serverId === serverId)
      .slice(0, Math.max(1, Math.min(limit, 20)))
      .map((row) => ({
        id: row.id,
        machineId: row.machineId,
        status: row.status,
        result: row.result,
        error: row.error,
        createdAt: row.createdAt,
        completedAt: row.completedAt,
      }))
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

    const attempts = sanitizeAttempts(message.attempts)
    const fallbacks = sanitizeFallbacks(message.serverFallbacks)
    const errorCode = isSpeedtestErrorCode(message.errorCode) ? message.errorCode : null
    const retryableInProgress =
      message.phase === 'failed' &&
      errorCode !== null &&
      SPEEDTEST_RETRYABLE_PORT_CODES.includes(errorCode) &&
      (message.attempt ?? 0) < (message.maxAttempts ?? 0)

    if (
      !retryableInProgress &&
      (message.phase === 'complete' ||
        message.phase === 'failed' ||
        message.phase === 'cancelled' ||
        message.phase === 'timed_out')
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
        errorCode:
          message.phase === 'complete'
            ? null
            : (errorCode ??
              (message.phase === 'cancelled'
                ? 'CANCELLED'
                : message.phase === 'timed_out'
                  ? 'TEST_TIMEOUT'
                  : classifySpeedtestErrorText(message.error))),
        serverId: message.serverId ?? null,
        serverName: message.serverName ?? null,
        serverHost: message.serverHost ?? null,
        resolvedIp: message.resolvedIp ?? null,
        transport: message.transport ?? null,
        downloadPort: message.downloadPort ?? null,
        uploadPort: message.uploadPort ?? null,
        effectiveStreams: message.effectiveStreams ?? null,
        actualDownloadDurationMs: message.actualDownloadDurationMs ?? null,
        actualUploadDurationMs: message.actualUploadDurationMs ?? null,
        selectionMs: message.selectionMs ?? null,
        attempts: message.attempts === undefined ? undefined : attempts,
        fallbacks: message.serverFallbacks === undefined ? undefined : fallbacks,
      })
      return true
    }

    const now = Date.now()
    const state = this.live.get(message.testId) ?? emptyLiveState(now)
    state.phase = retryableInProgress ? 'selecting' : message.phase
    state.progress = retryableInProgress ? Math.min(message.progress, 0.99) : message.progress
    state.currentMbps = message.currentMbps
    state.latencyMs = message.latencyMs ?? state.latencyMs
    state.jitterMs = message.jitterMs ?? state.jitterMs
    state.downloadMbps = message.downloadMbps ?? state.downloadMbps
    state.uploadMbps = message.uploadMbps ?? state.uploadMbps
    state.bytes = Math.max(state.bytes, message.bytes)
    state.elapsedMs = message.elapsedMs
    state.updatedAt = now
    state.serverId = message.serverId ?? state.serverId
    state.serverName = message.serverName ?? state.serverName
    state.serverHost = message.serverHost ?? state.serverHost
    state.resolvedIp = message.resolvedIp ?? state.resolvedIp
    state.transport = message.transport ?? state.transport
    state.currentPort = message.currentPort ?? state.currentPort
    state.downloadPort = message.downloadPort ?? state.downloadPort
    state.uploadPort = message.uploadPort ?? state.uploadPort
    state.effectiveStreams = message.effectiveStreams ?? state.effectiveStreams
    state.actualDownloadDurationMs =
      message.actualDownloadDurationMs ?? state.actualDownloadDurationMs
    state.actualUploadDurationMs = message.actualUploadDurationMs ?? state.actualUploadDurationMs
    state.attempt = message.attempt ?? state.attempt
    state.maxAttempts = message.maxAttempts ?? state.maxAttempts
    state.endpoint = message.endpoint ?? state.endpoint
    state.selectionMs = message.selectionMs ?? state.selectionMs
    state.errorCode = errorCode ?? state.errorCode
    if (attempts.length) state.attempts = attempts
    if (fallbacks.length) state.serverFallbacks = fallbacks
    if (message.currentMbps !== null && message.currentMbps > 0) {
      state.points.push({
        t: message.observedAt,
        mbps: message.currentMbps,
        phase: state.phase,
      })
      if (state.points.length > MAX_POINTS) state.points.splice(0, state.points.length - MAX_POINTS)
    }
    this.live.set(message.testId, state)

    const wasQueued = row.status === 'queued'
    const nextStatus: SpeedtestStatus =
      row.status === 'cancel_requested' ? 'cancel_requested' : 'running'
    if (
      wasQueued ||
      row.phase !== state.phase ||
      row.serverId !== state.serverId ||
      row.downloadPort !== state.downloadPort ||
      row.uploadPort !== state.uploadPort
    ) {
      this.db
        .update(speedTests)
        .set({
          status: nextStatus,
          phase: state.phase,
          startedAt: row.startedAt ?? message.observedAt,
          target:
            state.serverName && (state.serverHost ?? row.targetHost)
              ? `${state.serverName} · ${state.serverHost ?? row.targetHost}:${state.currentPort ?? row.targetPort}`
              : row.target,
          serverId: state.serverId,
          serverName: state.serverName,
          targetHost: state.serverHost ?? row.targetHost,
          resolvedIp: state.resolvedIp,
          transport: state.transport ?? row.transport,
          downloadPort: state.downloadPort,
          uploadPort: state.uploadPort,
          effectiveStreams: state.effectiveStreams,
          actualDownloadDurationMs: state.actualDownloadDurationMs,
          actualUploadDurationMs: state.actualUploadDurationMs,
          selectionMs: state.selectionMs,
          errorCode: state.errorCode,
          connectionAttempts: state.attempts,
          serverFallbacks: state.serverFallbacks,
          updatedAt: now,
        })
        .where(eq(speedTests.id, message.testId))
        .run()
    } else if (state.attempts.length || state.serverFallbacks.length) {
      this.db
        .update(speedTests)
        .set({
          connectionAttempts: state.attempts,
          serverFallbacks: state.serverFallbacks,
          selectionMs: state.selectionMs,
          errorCode: state.errorCode,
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
        errorCode: cancelled ? 'CANCELLED' : 'TEST_TIMEOUT',
        error: cancelled ? 'Cancellation timed out' : 'Speedtest exceeded its deadline',
      })
    }
    for (const [testId, ticket] of this.tickets) {
      if (ticket.expiresAt <= now) this.tickets.delete(testId)
    }
    return rows.length
  }

  private buildTarget(
    machine: typeof machines.$inferSelect,
    input: SpeedtestStartOptions,
    enforceLimits = true,
  ): ResolvedTarget {
    if (input.mode !== undefined && input.mode !== 'iperf3' && input.mode !== 'http') {
      throw new SpeedtestError('invalid_mode', 'Speedtest mode must be "iperf3" or "http"', 422)
    }
    if (
      input.durationSeconds !== undefined &&
      (!Number.isInteger(input.durationSeconds) ||
        input.durationSeconds < 3 ||
        input.durationSeconds > 30)
    ) {
      throw new SpeedtestError(
        'invalid_duration',
        'Test duration must be a whole number between 3 and 30 seconds',
        422,
      )
    }
    const selection = input.serverSelection
    const preferredServerId = input.preferredServerId ?? input.serverId
    const launch = {
      provider: input.provider,
      host: input.host,
      port: input.port,
      portExpression: input.portExpression,
      mode: input.mode as SpeedtestMode | undefined,
      transport: input.transport,
      serverSelection: selection,
      preferredServerId,
      direction: input.direction,
      downloadDurationSeconds: input.downloadDurationSeconds ?? input.durationSeconds ?? undefined,
      uploadDurationSeconds: input.uploadDurationSeconds ?? input.durationSeconds ?? undefined,
      warmupSeconds: input.warmupSeconds,
      streams: input.streams,
      reportingIntervalMs: input.reportingIntervalMs,
      ipVersion: input.ipVersion,
      interfaceName: input.interfaceName,
      connectionTimeoutMs: input.connectionTimeoutMs,
      confirmHighBandwidth: input.confirmHighBandwidth,
    }
    const effective = this.settingsService.effective(machine.id, launch as SpeedtestLaunchOverrides)
    const settings = effective.settings
    if (effective.provider === 'internal-http' || input.mode === 'http') {
      const http = this.resolveHttpTarget()
      const httpSettings: SpeedtestSettingsDTO = {
        ...settings,
        downloadDurationSeconds: Math.ceil(this.config.speedtestDownloadDurationMs / 1000),
        uploadDurationSeconds: Math.ceil(this.config.speedtestUploadDurationMs / 1000),
        warmupSeconds: 0,
      }
      const httpEffective = { ...effective, settings: httpSettings }
      // HTTP estimates are capped by the byte limits of the transfer endpoints.
      const estimate: SpeedtestTrafficEstimate = {
        bytes:
          (this.config.speedtestMaxDownloadBytes + this.config.speedtestMaxUploadBytes) *
          HTTP_ESTIMATED_MULTIPLIER,
        mbps: 1000,
        directions: 2,
        secondsPerDirection: 1,
      }
      if (enforceLimits) {
        this.settingsService.assertStartAllowed({
          machineId: machine.id,
          settings: httpSettings,
          estimate,
          confirmHighBandwidth: effective.confirmHighBandwidth,
        })
      }
      return {
        mode: 'http',
        provider: 'internal-http',
        targetKind: http.targetKind,
        effective: httpEffective,
        settings: httpSettings,
        candidates: [],
        primary: null,
        host: http.host,
        port: http.port,
        portExpression: null,
        durationSeconds: Math.max(
          httpSettings.downloadDurationSeconds,
          httpSettings.uploadDurationSeconds,
        ),
        timeoutMs: this.config.speedtestTimeoutMs,
        estimate,
        snapshot: this.snapshotFor(httpEffective, [], null, estimate),
        base: http.base,
      }
    }

    let candidates = this.settingsService.candidates(machine.id, effective)
    const requestedPorts = effective.portExpression
      ? parsePortExpression(effective.portExpression, settings.maxExpandedPorts)
      : null
    if (requestedPorts && effective.provider !== 'custom') {
      if (!requestedPorts.valid) {
        throw new SpeedtestError(
          'invalid_port',
          requestedPorts.error ?? 'Invalid port expression',
          422,
        )
      }
      candidates = candidates
        .map((candidate) => ({
          ...candidate,
          ports: requestedPorts.ports.filter((port) => candidate.ports.includes(port)),
        }))
        .filter((candidate) => candidate.ports.length > 0)
      if (!candidates.length) {
        throw new SpeedtestError(
          'invalid_port',
          'The requested ports are not published by any eligible server',
          422,
        )
      }
    }
    const primary = candidates[0] ?? null
    if (!primary) {
      throw new SpeedtestError('no_eligible_server', 'No speedtest server is available', 422)
    }
    for (const candidate of candidates) {
      if (!candidate.ports.length) {
        throw new SpeedtestError(
          'invalid_port',
          `${candidate.name} has no validated ports for this test`,
          422,
        )
      }
    }
    const estimate = this.settingsService.estimateTraffic(machine.id, effective, candidates)
    if (enforceLimits) {
      this.settingsService.assertStartAllowed({
        machineId: machine.id,
        settings,
        estimate,
        confirmHighBandwidth: effective.confirmHighBandwidth,
      })
    }
    const durationSeconds = Math.max(
      settings.downloadDurationSeconds,
      settings.uploadDurationSeconds,
    )
    const timeoutMs = this.iperf3Timeout(settings)
    return {
      mode: 'iperf3',
      provider: effective.provider === 'custom' ? 'external-iperf3' : effective.provider,
      targetKind: effective.provider === 'custom' ? 'custom' : 'external-iperf3',
      effective,
      settings,
      candidates,
      primary,
      host: primary.host,
      port: primary.ports[0] as number,
      portExpression: effective.portExpression,
      durationSeconds,
      timeoutMs,
      estimate,
      snapshot: this.snapshotFor(effective, candidates, primary, estimate),
    }
  }

  private buildIperf3Payload(
    testId: string,
    target: ResolvedTarget,
    fallbackCapable: boolean,
  ): Record<string, unknown> {
    const settings = target.settings
    if (!fallbackCapable) {
      // Older agents reject unknown payload fields. Give them one validated
      // target and port; automatic fallback remains a backend-side choice.
      return {
        testId,
        mode: 'iperf3',
        targetHost: target.host,
        targetPort: target.port,
        durationSeconds: Math.min(target.settings.downloadDurationSeconds, 30),
        latencyProbes: this.config.speedtestLatencyProbes,
        totalTimeoutMs: Math.min(target.timeoutMs, 180_000),
        target: target.primary
          ? speedtestTargetLabel(target.primary.name, target.host, target.port)
          : target.host,
      }
    }
    const lastSuccessfulPorts = this.lastSuccessfulPorts(
      target.candidates.map((candidate) => candidate.serverId),
    )
    return {
      testId,
      mode: 'iperf3',
      provider: 'external-iperf3',
      transport: settings.transport,
      candidates: target.candidates.map((candidate) => ({
        serverId: candidate.serverId,
        name: candidate.name,
        host: candidate.host,
        transport: candidate.transport,
        ports: candidate.ports,
        maxDurationSeconds: candidate.maxDurationSeconds,
        maxStreams: candidate.maxStreams,
        maxBitrateMbps: candidate.maxBitrateMbps,
        directions: candidate.directions,
      })),
      lastSuccessfulPorts,
      portStrategy: settings.retry.portStrategy,
      retry: {
        onBusy: settings.retry.onBusy,
        onRefused: settings.retry.onRefused,
        onTimeout: settings.retry.onTimeout,
        maxPortAttempts: settings.retry.maxPortAttempts,
        minDelayMs: settings.retry.minRetryDelayMs,
        maxDelayMs: settings.retry.maxRetryDelayMs,
      },
      serverFallbackEnabled: settings.serverFallbackEnabled,
      maxServersAttempted: settings.maxServersAttempted,
      selectionDeadlineMs: settings.selectionDeadlineMs,
      downloadDurationSeconds: settings.downloadDurationSeconds,
      uploadDurationSeconds: settings.uploadDurationSeconds,
      warmupSeconds: settings.warmupSeconds,
      streams: settings.streams,
      reportingIntervalMs: settings.reportingIntervalMs,
      ipVersion: settings.ipVersion,
      interfaceName: settings.interfaceName,
      connectionTimeoutMs: settings.connectionTimeoutMs,
      direction: settings.direction,
      latencyProbes: this.config.speedtestLatencyProbes,
      totalTimeoutMs: target.timeoutMs,
      maxTestBytes: this.maxTestBytes(target.estimate, settings),
      maxAggregateBitrateMbps: settings.maxAggregateBitrateMbps,
      allowPrivateTargets: settings.allowPrivateTargets,
      trustedPrivateCidrs: settings.trustedPrivateCidrs,
      target: target.primary
        ? `${target.primary.name} · ${target.host}:${target.port}`
        : target.host,
    }
  }

  private iperf3Timeout(settings: SpeedtestSettingsDTO): number {
    const latencyBudget = this.config.speedtestLatencyProbes * 5_000
    const transferBudget =
      (settings.downloadDurationSeconds +
        settings.uploadDurationSeconds +
        settings.warmupSeconds * 2) *
        1000 +
      25_000
    return Math.min(
      MAX_IPERF3_TIMEOUT_MS,
      Math.max(30_000, settings.selectionDeadlineMs + transferBudget + latencyBudget + 15_000),
    )
  }

  private maxTestBytes(estimate: SpeedtestTrafficEstimate, settings: SpeedtestSettingsDTO): number {
    return Math.min(
      settings.maxEstimatedTrafficBytes,
      Math.max(estimate.bytes * 2, estimate.bytes + 256 * 1024 * 1024),
    )
  }

  private lastSuccessfulPorts(serverIds: string[]): Record<string, number> {
    if (!serverIds.length) return {}
    const rows = this.db
      .select({
        serverId: speedTests.serverId,
        downloadPort: speedTests.downloadPort,
        uploadPort: speedTests.uploadPort,
      })
      .from(speedTests)
      .where(and(inArray(speedTests.serverId, serverIds), eq(speedTests.status, 'completed')))
      .orderBy(desc(speedTests.createdAt))
      .limit(100)
      .all()
    const result: Record<string, number> = {}
    for (const row of rows) {
      if (!row.serverId || result[row.serverId]) continue
      const port = row.downloadPort ?? row.uploadPort
      if (port) result[row.serverId] = port
    }
    return result
  }

  private snapshotFor(
    effective: EffectiveSpeedtestConfig,
    candidates: SpeedtestServerCandidate[],
    primary: SpeedtestServerCandidate | null,
    estimate: SpeedtestTrafficEstimate | null,
  ): SpeedtestConfigSnapshot {
    const settings = effective.settings
    return {
      provider: effective.provider === 'custom' ? 'external-iperf3' : effective.provider,
      transport: settings.transport,
      serverSelection: settings.serverSelection,
      preferredRegion: settings.preferredRegion,
      serverId: primary?.serverId ?? null,
      serverName: primary?.name ?? null,
      serverHost: primary?.host ?? null,
      portExpression: effective.portExpression,
      country: primary?.country ?? null,
      region: primary?.region ?? null,
      capacityMbps: primary?.capacityMbps ?? null,
      candidates,
      direction: settings.direction,
      downloadDurationSeconds: settings.downloadDurationSeconds,
      uploadDurationSeconds: settings.uploadDurationSeconds,
      warmupSeconds: settings.warmupSeconds,
      streams: settings.streams,
      reportingIntervalMs: settings.reportingIntervalMs,
      ipVersion: settings.ipVersion,
      interfaceName: settings.interfaceName,
      connectionTimeoutMs: settings.connectionTimeoutMs,
      portStrategy: settings.retry.portStrategy,
      retry: settings.retry,
      serverFallbackEnabled: settings.serverFallbackEnabled,
      maxServersAttempted: settings.maxServersAttempted,
      selectionDeadlineMs: settings.selectionDeadlineMs,
      maxDurationSeconds: settings.maxDurationSeconds,
      maxStreams: settings.maxStreams,
      maxBitrateMbps: settings.maxAggregateBitrateMbps,
      maxEstimatedTrafficBytes: settings.maxEstimatedTrafficBytes,
      highBandwidthThresholdBytes: settings.highBandwidthThresholdBytes,
      estimatedTrafficBytes: estimate?.bytes ?? 0,
    }
  }

  private resolveHttpTarget(): {
    host: string
    port: number
    targetKind: SpeedtestTargetKind
    base: string
  } {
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
      host: parsed.hostname,
      port,
      targetKind: monitoringServer ? 'monitoring-server' : 'custom',
      base,
    }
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
        errorCode: 'CANCELLED',
        error: input.ok ? 'Cancelled by administrator' : (input.error ?? 'Cancellation failed'),
        serverId: state?.serverId ?? row.serverId,
        serverName: state?.serverName ?? row.serverName,
        serverHost: state?.serverHost ?? row.targetHost,
        downloadPort: state?.downloadPort ?? row.downloadPort,
        uploadPort: state?.uploadPort ?? row.uploadPort,
        attempts: state?.attempts,
        fallbacks: state?.serverFallbacks,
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
        errorCode:
          resultStatus === 'complete'
            ? null
            : isSpeedtestErrorCode(result?.errorCode)
              ? (result.errorCode as SpeedtestErrorCode)
              : resultStatus === 'cancelled'
                ? 'CANCELLED'
                : resultStatus === 'timed_out'
                  ? 'TEST_TIMEOUT'
                  : classifySpeedtestErrorText(
                      typeof result?.error === 'string' ? result.error : input.error,
                    ),
        serverId: stringOrNull(result?.serverId),
        serverName: stringOrNull(result?.serverName),
        serverHost: stringOrNull(result?.serverHost),
        resolvedIp: stringOrNull(result?.resolvedIp),
        transport:
          result?.transport === 'tcp' || result?.transport === 'udp'
            ? (result.transport as SpeedtestTransport)
            : null,
        downloadPort: portOrNull(result?.downloadPort),
        uploadPort: portOrNull(result?.uploadPort),
        effectiveStreams: numberOrNull(result?.effectiveStreams),
        actualDownloadDurationMs: numberOrNull(result?.actualDownloadDurationMs),
        actualUploadDurationMs: numberOrNull(result?.actualUploadDurationMs),
        selectionMs: numberOrNull(result?.selectionMs),
        attempts: result?.attempts === undefined ? undefined : sanitizeAttempts(result.attempts),
        fallbacks:
          result?.serverFallbacks === undefined
            ? undefined
            : sanitizeFallbacks(result.serverFallbacks),
      })
      return
    }
    const state = this.live.get(input.requestId)
    const timedOut = /deadline|expired|timeout|timed out/i.test(input.error ?? '')
    const errorCode = timedOut
      ? 'TEST_TIMEOUT'
      : row.status === 'cancel_requested'
        ? 'CANCELLED'
        : classifySpeedtestErrorText(input.error)
    this.finalize(row, {
      status: timedOut ? 'timed_out' : row.status === 'cancel_requested' ? 'cancelled' : 'failed',
      phase: timedOut ? 'timed_out' : row.status === 'cancel_requested' ? 'cancelled' : 'failed',
      latencyMs: state?.latencyMs ?? row.latencyMs,
      jitterMs: state?.jitterMs ?? row.jitterMs,
      downloadMbps: state?.downloadMbps ?? row.downloadMbps,
      uploadMbps: state?.uploadMbps ?? row.uploadMbps,
      bytes: state?.bytes ?? row.bytesTransferred,
      errorCode,
      error: input.error ?? 'Agent completed the command without a final speedtest report',
      serverId: state?.serverId ?? row.serverId,
      serverName: state?.serverName ?? row.serverName,
      serverHost: state?.serverHost ?? row.targetHost,
      resolvedIp: state?.resolvedIp ?? row.resolvedIp,
      transport: state?.transport ?? (row.transport as SpeedtestTransport),
      downloadPort: state?.downloadPort ?? row.downloadPort,
      uploadPort: state?.uploadPort ?? row.uploadPort,
      effectiveStreams: state?.effectiveStreams ?? row.effectiveStreams,
      actualDownloadDurationMs: state?.actualDownloadDurationMs ?? row.actualDownloadDurationMs,
      actualUploadDurationMs: state?.actualUploadDurationMs ?? row.actualUploadDurationMs,
      selectionMs: state?.selectionMs ?? row.selectionMs,
      attempts: state?.attempts,
      fallbacks: state?.serverFallbacks,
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
      errorCode?: SpeedtestErrorCode | null
      serverId?: string | null
      serverName?: string | null
      serverHost?: string | null
      resolvedIp?: string | null
      transport?: SpeedtestTransport | null
      downloadPort?: number | null
      uploadPort?: number | null
      effectiveStreams?: number | null
      actualDownloadDurationMs?: number | null
      actualUploadDurationMs?: number | null
      selectionMs?: number | null
      attempts?: SpeedtestAttempt[]
      fallbacks?: SpeedtestServerFallbackEvent[]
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
        errorCode:
          input.errorCode === undefined ? (state?.errorCode ?? row.errorCode) : input.errorCode,
        target:
          (input.serverName ?? state?.serverName) && (input.serverHost ?? state?.serverHost)
            ? `${input.serverName ?? state?.serverName} · ${input.serverHost ?? state?.serverHost}:${
                input.downloadPort ?? input.uploadPort ?? state?.currentPort ?? row.targetPort
              }`
            : row.target,
        serverId: input.serverId ?? state?.serverId ?? row.serverId,
        serverName: input.serverName ?? state?.serverName ?? row.serverName,
        targetHost: input.serverHost ?? state?.serverHost ?? row.targetHost,
        resolvedIp: input.resolvedIp ?? state?.resolvedIp ?? row.resolvedIp,
        transport: input.transport ?? state?.transport ?? row.transport,
        downloadPort: input.downloadPort ?? state?.downloadPort ?? row.downloadPort,
        uploadPort: input.uploadPort ?? state?.uploadPort ?? row.uploadPort,
        effectiveStreams: input.effectiveStreams ?? state?.effectiveStreams ?? row.effectiveStreams,
        actualDownloadDurationMs:
          input.actualDownloadDurationMs ??
          state?.actualDownloadDurationMs ??
          row.actualDownloadDurationMs,
        actualUploadDurationMs:
          input.actualUploadDurationMs ??
          state?.actualUploadDurationMs ??
          row.actualUploadDurationMs,
        selectionMs: input.selectionMs ?? state?.selectionMs ?? row.selectionMs,
        connectionAttempts: input.attempts ?? state?.attempts ?? [],
        serverFallbacks: input.fallbacks ?? state?.serverFallbacks ?? [],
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
      errorCode: input.errorCode ?? null,
      downloadMbps,
      uploadMbps,
      latencyMs,
      serverId: input.serverId ?? state?.serverId ?? row.serverId,
      downloadPort: input.downloadPort ?? state?.downloadPort ?? row.downloadPort,
      uploadPort: input.uploadPort ?? state?.uploadPort ?? row.uploadPort,
    })
    this.bus.emit('speedtest.updated', { test: this.get(row.id) })
  }

  private toDto(row: typeof speedTests.$inferSelect): SpeedtestDTO {
    const state = this.live.get(row.id)
    const active = isSpeedtestActiveStatus(row.status)
    const snapshot = (row.configSnapshot as SpeedtestConfigSnapshot | null) ?? null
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
      provider: row.provider,
      serverId: state?.serverId ?? row.serverId,
      serverName: state?.serverName ?? row.serverName,
      targetHost: state?.serverHost ?? row.targetHost,
      targetPort: row.targetPort,
      resolvedIp: state?.resolvedIp ?? row.resolvedIp,
      downloadPort: state?.downloadPort ?? row.downloadPort,
      uploadPort: state?.uploadPort ?? row.uploadPort,
      transport: (state?.transport ?? row.transport) as SpeedtestTransport,
      durationSeconds: row.durationSeconds,
      downloadDurationSeconds: row.downloadDurationSeconds,
      uploadDurationSeconds: row.uploadDurationSeconds,
      requestedStreams: row.requestedStreams,
      effectiveStreams: state?.effectiveStreams ?? row.effectiveStreams,
      actualDownloadDurationMs: state?.actualDownloadDurationMs ?? row.actualDownloadDurationMs,
      actualUploadDurationMs: state?.actualUploadDurationMs ?? row.actualUploadDurationMs,
      portStrategy: (row.portStrategy as SpeedtestPortStrategy | null) ?? null,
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
      estimatedTrafficBytes: row.estimatedTrafficBytes,
      selectionMs: state?.selectionMs ?? row.selectionMs,
      attempts:
        state?.attempts ??
        ((row.connectionAttempts as SpeedtestAttempt[] | null) ?? []).slice(0, MAX_ATTEMPTS),
      serverFallbacks:
        state?.serverFallbacks ??
        ((row.serverFallbacks as SpeedtestServerFallbackEvent[] | null) ?? []).slice(
          0,
          MAX_FALLBACKS,
        ),
      errorCode: state?.errorCode ?? (row.errorCode as SpeedtestErrorCode | null),
      error: row.error,
      points: state?.points ?? (row.samples as SpeedtestPoint[]),
      limits: {
        downloadDurationMs: this.config.speedtestDownloadDurationMs,
        uploadDurationMs: this.config.speedtestUploadDurationMs,
        maxDownloadBytes: this.config.speedtestMaxDownloadBytes,
        maxUploadBytes: this.config.speedtestMaxUploadBytes,
        totalTimeoutMs:
          row.mode === 'iperf3'
            ? this.iperf3Timeout(
                snapshot
                  ? {
                      ...DEFAULT_SPEEDTEST_SETTINGS,
                      ...snapshot,
                      retry: snapshot.retry,
                    }
                  : DEFAULT_SPEEDTEST_SETTINGS,
              )
            : this.config.speedtestTimeoutMs,
        latencyProbes: this.config.speedtestLatencyProbes,
        defaultDurationSeconds: this.config.speedtestDefaultDurationSeconds,
        maxStreams: snapshot?.maxStreams ?? DEFAULT_SPEEDTEST_SETTINGS.maxStreams,
        maxEstimatedTrafficBytes:
          snapshot?.maxEstimatedTrafficBytes ?? DEFAULT_SPEEDTEST_SETTINGS.maxEstimatedTrafficBytes,
        highBandwidthThresholdBytes:
          snapshot?.highBandwidthThresholdBytes ??
          DEFAULT_SPEEDTEST_SETTINGS.highBandwidthThresholdBytes,
        selectionDeadlineMs:
          snapshot?.selectionDeadlineMs ?? DEFAULT_SPEEDTEST_SETTINGS.selectionDeadlineMs,
      },
      configSnapshot: snapshot,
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

function emptyLiveState(now: number): LiveState {
  return {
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
    serverId: null,
    serverName: null,
    serverHost: null,
    resolvedIp: null,
    transport: null,
    currentPort: null,
    downloadPort: null,
    uploadPort: null,
    effectiveStreams: null,
    actualDownloadDurationMs: null,
    actualUploadDurationMs: null,
    attempt: null,
    maxAttempts: null,
    endpoint: null,
    selectionMs: null,
    errorCode: null,
    attempts: [],
    serverFallbacks: [],
  }
}

function sanitizeAttempts(value: unknown): SpeedtestAttempt[] {
  if (!Array.isArray(value)) return []
  return value
    .filter(
      (entry): entry is SpeedtestAttempt =>
        typeof entry === 'object' &&
        entry !== null &&
        typeof (entry as SpeedtestAttempt).serverId === 'string' &&
        typeof (entry as SpeedtestAttempt).host === 'string' &&
        Number.isInteger((entry as SpeedtestAttempt).port),
    )
    .slice(0, MAX_ATTEMPTS)
    .map((entry) => ({
      serverId: entry.serverId.slice(0, 128),
      serverName: String(entry.serverName ?? '').slice(0, 160),
      host: entry.host.slice(0, 253),
      port: entry.port,
      phase: normalizeAttemptPhase(entry.phase),
      reason: String(entry.reason ?? '').slice(0, 320),
      code: isSpeedtestErrorCode(entry.code) ? entry.code : null,
      at: Number.isFinite(entry.at) ? Math.trunc(entry.at) : Date.now(),
      connected: entry.connected === true,
    }))
}

function sanitizeFallbacks(value: unknown): SpeedtestServerFallbackEvent[] {
  if (!Array.isArray(value)) return []
  return value
    .filter(
      (entry): entry is SpeedtestServerFallbackEvent =>
        typeof entry === 'object' &&
        entry !== null &&
        typeof (entry as SpeedtestServerFallbackEvent).fromServerId === 'string' &&
        typeof (entry as SpeedtestServerFallbackEvent).toServerId === 'string',
    )
    .slice(0, MAX_FALLBACKS)
    .map((entry) => ({
      fromServerId: entry.fromServerId.slice(0, 128),
      fromServerName: String(entry.fromServerName ?? '').slice(0, 160),
      toServerId: entry.toServerId.slice(0, 128),
      toServerName: String(entry.toServerName ?? '').slice(0, 160),
      reason: String(entry.reason ?? '').slice(0, 320),
      at: Number.isFinite(entry.at) ? Math.trunc(entry.at) : Date.now(),
    }))
}

function normalizeAttemptPhase(value: unknown): SpeedtestAttempt['phase'] {
  if (value === 'latency' || value === 'download' || value === 'upload' || value === 'selecting') {
    return value
  }
  return 'selecting'
}

function terminalStatus(phase: string): SpeedtestStatus {
  if (phase === 'complete') return 'completed'
  if (phase === 'cancelled') return 'cancelled'
  if (phase === 'timed_out') return 'timed_out'
  return 'failed'
}

function classifySpeedtestErrorText(value: string | null | undefined): SpeedtestErrorCode {
  const text = (value ?? '').toLowerCase()
  if (!text) return 'UNKNOWN_ERROR'
  if (text.includes('server is busy') || text.includes('busy running a test')) return 'SERVER_BUSY'
  if (text.includes('connection refused')) return 'CONNECTION_REFUSED'
  if (text.includes('no route to host') || text.includes('unreachable')) return 'HOST_UNREACHABLE'
  if (
    text.includes('name or service not known') ||
    text.includes('no such host') ||
    text.includes('name resolution')
  ) {
    return 'DNS_FAILURE'
  }
  if (text.includes('authentication') || text.includes('password')) {
    return 'AUTHENTICATION_REQUIRED'
  }
  if (text.includes('unknown parameter') || text.includes('unrecognized option')) {
    return 'SERVER_REJECTED_PARAMETERS'
  }
  if (text.includes('protocol') && text.includes('mismatch')) return 'PROTOCOL_MISMATCH'
  if (text.includes('not installed') || text.includes('not found in path')) {
    return 'IPERF3_NOT_INSTALLED'
  }
  if (text.includes('traffic limit')) return 'TRAFFIC_LIMIT_REACHED'
  if (text.includes('timed out') || text.includes('timeout') || text.includes('deadline')) {
    return 'TEST_TIMEOUT'
  }
  return 'UNKNOWN_ERROR'
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function portOrNull(value: unknown): number | null {
  const parsed = numberOrNull(value)
  return parsed !== null && Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535
    ? parsed
    : null
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value ? value.slice(0, 253) : null
}

function tokensMatch(expected: string, provided: string): boolean {
  const left = Buffer.from(expected)
  const right = Buffer.from(provided)
  return left.length === right.length && timingSafeEqual(left, right)
}
