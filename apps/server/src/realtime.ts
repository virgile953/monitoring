import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '@monitoring/database'
import {
  agentSessions,
  availabilityEvents,
  machines,
  networkInterfaces,
} from '@monitoring/database'
import type { AgentMessage } from '@monitoring/protocol'
import {
  AGENT_MESSAGE_MAX_BYTES,
  AgentMessageSchema,
  DASHBOARD_MESSAGE_MAX_BYTES,
  DashboardClientMessageSchema,
} from '@monitoring/protocol'
import { PROTOCOL_VERSION } from '@monitoring/shared'
import { and, eq, isNull } from 'drizzle-orm'
import type { EventBus } from './events.ts'
import type { Logger } from './logger.ts'
import type { AgentCommandService } from './services/agent-commands.ts'
import type { IncidentService } from './services/incidents.ts'
import type { LatencyService } from './services/latency.ts'
import type { MachineService } from './services/machines.ts'
import type { ProvisioningService } from './services/provisioning.ts'
import type { SpeedtestService } from './services/speedtest.ts'
import type { TelemetryService } from './services/telemetry.ts'

export interface AgentSocketData {
  kind: 'agent'
  machineId: string
  credentialId: string
  connectedAt: number
  announced: boolean
  capabilities: string[]
  bootId: string | null
  sessionId: string | null
  lastSeq: number
  windowStart: number
  windowCount: number
  lastPersistedAt: number
  shutdown: boolean
}

export interface DashboardSocketData {
  kind: 'dashboard'
  userId: string
  role: string
  subscriptions: Set<string> | null
  connectedAt: number
  windowStart: number
  windowCount: number
}

export type SocketData = AgentSocketData | DashboardSocketData

const MAX_QUEUED_BYTES = 1_500_000

export class RealtimeHub {
  private readonly agentSockets = new Map<string, Bun.ServerWebSocket<AgentSocketData>>()
  private readonly dashboardSockets = new Set<Bun.ServerWebSocket<DashboardSocketData>>()
  private unsubscribers: Array<() => void> = []

  constructor(
    private readonly db: AppDatabase,
    private readonly machines: MachineService,
    private readonly telemetry: TelemetryService,
    private readonly incidents: IncidentService,
    private readonly provisioning: ProvisioningService | null,
    private readonly commands: AgentCommandService,
    private readonly latency: LatencyService,
    private readonly speedtests: SpeedtestService,
    private readonly bus: EventBus,
    private readonly logger: Logger,
  ) {
    this.subscribe()
  }

  /** Constructs the Bun websocket handler shared by the app and agent listeners. */
  handlers(): Bun.WebSocketHandler<SocketData> {
    return {
      open: (ws) => {
        if (ws.data.kind === 'dashboard') {
          this.dashboardSockets.add(ws as unknown as Bun.ServerWebSocket<DashboardSocketData>)
          this.sendDashboard(ws, {
            type: 'hello',
            serverTime: Date.now(),
            protocolVersion: PROTOCOL_VERSION,
            machineCount: this.machines.listSummaries().length,
          })
          this.sendSnapshot(ws)
        } else {
          const agentWs = ws as unknown as Bun.ServerWebSocket<AgentSocketData>
          const current = this.agentSockets.get(agentWs.data.machineId)
          if (current && current !== ws) {
            this.sendAgent(current, {
              type: 'error',
              code: 'machine_mismatch',
              message: 'Connection replaced by a newer agent session',
              fatal: true,
            })
            current.close(4001, 'replaced')
          }
          this.agentSockets.set(agentWs.data.machineId, agentWs)
          setTimeout(() => {
            if (!agentWs.data.announced) {
              this.sendAgent(agentWs, {
                type: 'error',
                code: 'unauthorized',
                message: 'An authenticated announcement is required',
                fatal: true,
              })
              agentWs.close(4002, 'announcement required')
            }
          }, 15_000).unref?.()
        }
      },
      message: (ws, raw) => {
        try {
          if (ws.data.kind === 'agent') this.handleAgentMessage(ws, raw)
          else this.handleDashboardMessage(ws, raw)
        } catch (error) {
          this.logger.error('websocket.message.failed', {
            kind: ws.data.kind,
            error: error instanceof Error ? error.message : String(error),
          })
          if (ws.data.kind === 'agent') {
            this.sendAgent(ws, {
              type: 'error',
              code: 'internal',
              message: 'The server could not process the message',
              fatal: false,
            })
          }
        }
      },
      close: (ws, code, reason) => {
        if (ws.data.kind === 'agent') {
          const agentWs = ws as unknown as Bun.ServerWebSocket<AgentSocketData>
          if (this.agentSockets.get(agentWs.data.machineId) === agentWs) {
            this.agentSockets.delete(agentWs.data.machineId)
            this.commands.onDisconnect(agentWs.data.machineId)
            if (!agentWs.data.shutdown) {
              this.machines.recordEvent(agentWs.data.machineId, 'agent.disconnected', null, null, {
                code,
                reason: reason.toString().slice(0, 200) || null,
              })
            }
          }
        } else {
          this.dashboardSockets.delete(ws as unknown as Bun.ServerWebSocket<DashboardSocketData>)
        }
      },
      drain: () => {},
    }
  }

  sendToAgent(machineId: string, message: unknown): boolean {
    const socket = this.agentSockets.get(machineId)
    if (!socket) return false
    this.sendAgent(socket, message)
    return true
  }

  disconnectMachine(machineId: string, reason = 'Credential revoked'): void {
    const socket = this.agentSockets.get(machineId)
    if (!socket) return
    this.sendAgent(socket, { type: 'revoked', reason })
    socket.close(4003, 'revoked')
    this.agentSockets.delete(machineId)
  }

  stop(): void {
    for (const unsubscribe of this.unsubscribers) unsubscribe()
    this.unsubscribers = []
    for (const socket of this.agentSockets.values()) socket.close(1001, 'server shutting down')
    for (const socket of this.dashboardSockets) socket.close(1001, 'server shutting down')
    this.agentSockets.clear()
    this.dashboardSockets.clear()
  }

  broadcastSystemEvent(): void {
    for (const socket of this.dashboardSockets) this.sendSnapshot(socket)
  }

  private subscribe(): void {
    this.unsubscribers.push(
      this.bus.on('telemetry.received', (payload) => {
        const message = {
          type: 'telemetry' as const,
          machineId: payload.machineId,
          receivedAt: payload.receivedAt,
          observedAt: payload.observedAt,
          netRxBps: payload.netRxBps,
          netTxBps: payload.netTxBps,
          snapshot: payload.snapshot,
        }
        for (const socket of this.dashboardSockets) {
          if (socket.data.subscriptions && !socket.data.subscriptions.has(payload.machineId))
            continue
          this.sendDashboard(socket, message)
        }
      }),
      this.bus.on('machine.changed', ({ machineId }) => {
        try {
          const machine = this.machines.getSummary(machineId)
          if (!machine) return
          for (const socket of this.dashboardSockets) {
            this.sendDashboard(socket, { type: 'machine.updated', machine })
          }
        } catch (error) {
          this.logger.warn('websocket.machine_update.failed', {
            machineId,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }),
      this.bus.on('machine.removed', ({ machineId }) => {
        for (const socket of this.dashboardSockets) {
          if (socket.data.subscriptions) socket.data.subscriptions.delete(machineId)
        }
      }),
      this.bus.on('incident.changed', ({ incidentId }) => {
        const incident = this.incidents.get(incidentId)
        if (!incident) return
        for (const socket of this.dashboardSockets) {
          this.sendDashboard(socket, { type: 'incident.updated', incident })
        }
      }),
      this.bus.on('availability.event', ({ eventId }) => {
        const row = this.db
          .select()
          .from(availabilityEvents)
          .where(eq(availabilityEvents.id, eventId))
          .get()
        if (!row) return
        for (const socket of this.dashboardSockets) {
          this.sendDashboard(socket, { type: 'event', event: this.machines.eventDto(row) })
        }
      }),
      this.bus.on('latency.plan.changed', ({ sourceMachineId }) => {
        this.sendLatencyPlan(sourceMachineId)
      }),
      this.bus.on('latency.changed', ({ cell }) => {
        for (const socket of this.dashboardSockets) {
          this.sendDashboard(socket, { type: 'latency.updated', cell })
        }
      }),
      this.bus.on('speedtest.updated', ({ test }) => {
        for (const socket of this.dashboardSockets) {
          if (socket.data.subscriptions && !socket.data.subscriptions.has(test.machineId)) continue
          this.sendDashboard(socket, { type: 'speedtest.updated', test })
        }
      }),
      this.bus.on('provisioning.changed', ({ jobId }) => {
        if (!this.provisioning) return
        const job = this.provisioning.getJob(jobId)
        if (!job) return
        for (const socket of this.dashboardSockets) {
          this.sendDashboard(socket, { type: 'provisioning.updated', job })
        }
      }),
    )
  }

  private handleAgentMessage(socket: Bun.ServerWebSocket<SocketData>, raw: string | Buffer): void {
    const ws = socket as unknown as Bun.ServerWebSocket<AgentSocketData>
    if (raw.length > AGENT_MESSAGE_MAX_BYTES) {
      this.sendAgent(ws, {
        type: 'error',
        code: 'invalid_message',
        message: 'Message exceeds the maximum size',
        fatal: true,
      })
      ws.close(4009, 'message too large')
      return
    }
    const now = Date.now()
    if (now - ws.data.windowStart > 10_000) {
      ws.data.windowStart = now
      ws.data.windowCount = 0
    }
    ws.data.windowCount += 1
    if (ws.data.windowCount > 400) {
      this.sendAgent(ws, {
        type: 'error',
        code: 'rate_limited',
        message: 'Too many messages',
        fatal: false,
      })
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8'))
    } catch {
      this.sendAgent(ws, {
        type: 'error',
        code: 'invalid_message',
        message: 'Message is not valid JSON',
        fatal: false,
      })
      return
    }
    const result = AgentMessageSchema.safeParse(parsed)
    if (!result.success) {
      this.sendAgent(ws, {
        type: 'error',
        code: 'invalid_message',
        message: result.error.issues[0]?.message ?? 'Invalid message',
        fatal: false,
      })
      return
    }
    const message = result.data
    if (!ws.data.announced && message.type !== 'announce') {
      this.sendAgent(ws, {
        type: 'error',
        code: 'unauthorized',
        message: 'Announcement required before other messages',
        fatal: true,
      })
      ws.close(4002, 'announcement required')
      return
    }
    if (message.type === 'announce') {
      this.handleAnnouncement(ws, message)
      return
    }
    if (!ws.data.announced) return
    if (
      message.type === 'heartbeat' ||
      message.type === 'telemetry' ||
      message.type === 'telemetry_batch' ||
      message.type === 'processes'
    ) {
      if (message.bootId !== ws.data.bootId || message.sessionId !== ws.data.sessionId) {
        this.sendAgent(ws, {
          type: 'error',
          code: 'machine_mismatch',
          message: 'Boot or session identifier does not match the announcement',
          fatal: true,
        })
        ws.close(4008, 'session mismatch')
        return
      }
    }
    if ('seq' in message) {
      if (message.seq <= ws.data.lastSeq) {
        this.sendAgent(ws, { type: 'ack', ackSeq: message.seq, serverTime: now })
        return
      }
      ws.data.lastSeq = message.seq
    }
    switch (message.type) {
      case 'heartbeat': {
        this.machines.markOnlineFromPresence(ws.data.machineId, now)
        this.touchSession(ws.data.sessionId, message.seq, now)
        this.sendAgent(ws, { type: 'ack', ackSeq: message.seq, serverTime: now })
        break
      }
      case 'telemetry': {
        const result = this.telemetry.ingest(
          {
            machineId: ws.data.machineId,
            bootId: message.bootId,
            sessionId: message.sessionId,
            receivedAt: now,
            currentSessionId: ws.data.sessionId,
          },
          message.seq,
          message.observedAt,
          message.snapshot,
        )
        if (result.accepted || result.duplicate) {
          this.sendAgent(ws, { type: 'ack', ackSeq: message.seq, serverTime: now })
        } else {
          this.sendAgent(ws, {
            type: 'error',
            code: 'invalid_message',
            message: `Telemetry rejected: ${result.reason ?? 'unknown reason'}`,
            fatal: false,
          })
        }
        break
      }
      case 'telemetry_batch': {
        const results = this.telemetry.ingestBatch(
          {
            machineId: ws.data.machineId,
            bootId: message.bootId,
            sessionId: message.sessionId,
            receivedAt: now,
            currentSessionId: ws.data.sessionId,
          },
          message,
        )
        const last = message.items.reduce((max, item) => Math.max(max, item.seq), 0)
        const accepted = results.filter((entry) => entry.accepted || entry.duplicate).length
        if (accepted === results.length) {
          this.sendAgent(ws, { type: 'ack', ackSeq: last, serverTime: now })
        } else {
          const rejected = results.find((entry) => !entry.accepted && !entry.duplicate)
          this.sendAgent(ws, {
            type: 'error',
            code: 'invalid_message',
            message: `Batch partially rejected at sequence ${rejected?.sequence ?? last}: ${rejected?.reason ?? 'unknown'}`,
            fatal: false,
          })
        }
        break
      }
      case 'command_result': {
        if (message.bootId !== ws.data.bootId || message.sessionId !== ws.data.sessionId) {
          this.sendAgent(ws, {
            type: 'error',
            code: 'machine_mismatch',
            message: 'Command result session does not match the authenticated agent',
            fatal: false,
          })
          break
        }
        this.commands.complete(
          ws.data.machineId,
          message.requestId,
          message.ok,
          message.result ?? null,
          message.error ?? null,
        )
        break
      }
      case 'latency_report': {
        if (message.bootId !== ws.data.bootId || message.sessionId !== ws.data.sessionId) {
          this.sendAgent(ws, {
            type: 'error',
            code: 'machine_mismatch',
            message: 'Latency report session does not match the authenticated agent',
            fatal: false,
          })
          break
        }
        this.latency.ingest(ws.data.machineId, message, ws.data.sessionId)
        break
      }
      case 'speedtest_progress': {
        if (message.bootId !== ws.data.bootId || message.sessionId !== ws.data.sessionId) {
          this.sendAgent(ws, {
            type: 'error',
            code: 'machine_mismatch',
            message: 'Speedtest progress session does not match the authenticated agent',
            fatal: false,
          })
          break
        }
        this.speedtests.ingest(ws.data.machineId, message)
        break
      }
      case 'inventory': {
        this.telemetry.recordInventory(
          ws.data.machineId,
          message.observedAt,
          message.inventory,
          message.tailscale ?? null,
        )
        this.sendAgent(ws, { type: 'ack', ackSeq: message.seq, serverTime: now })
        break
      }
      case 'containers': {
        this.telemetry.recordContainers(ws.data.machineId, message.containers)
        this.sendAgent(ws, { type: 'ack', ackSeq: message.seq, serverTime: now })
        break
      }
      case 'services': {
        this.telemetry.recordServices(ws.data.machineId, message.services)
        this.sendAgent(ws, { type: 'ack', ackSeq: message.seq, serverTime: now })
        break
      }
      case 'processes': {
        const result = this.telemetry.recordProcesses(
          ws.data.machineId,
          message.observedAt,
          now,
          message.totalProcessCount,
          message.processes,
        )
        if (result.accepted) {
          this.sendAgent(ws, { type: 'ack', ackSeq: message.seq, serverTime: now })
        } else {
          this.sendAgent(ws, {
            type: 'error',
            code: 'invalid_message',
            message: `Process report rejected: ${result.reason ?? 'unknown reason'}`,
            fatal: false,
          })
        }
        break
      }
      case 'updates': {
        this.telemetry.recordUpdates(ws.data.machineId, message.updates)
        this.sendAgent(ws, { type: 'ack', ackSeq: message.seq, serverTime: now })
        break
      }
      case 'collector_status': {
        this.telemetry.recordCollectors(ws.data.machineId, message.collectors)
        this.sendAgent(ws, { type: 'ack', ackSeq: message.seq, serverTime: now })
        break
      }
      case 'shutdown': {
        ws.data.shutdown = true
        this.db
          .update(agentSessions)
          .set({ endedAt: now, endReason: message.reason })
          .where(and(eq(agentSessions.sessionId, message.sessionId), isNull(agentSessions.endedAt)))
          .run()
        this.machines.recordEvent(ws.data.machineId, 'agent.shutdown', null, null, {
          reason: message.reason,
          at: message.at,
        })
        ws.close(1000, 'agent shutdown')
        break
      }
      default:
        break
    }
  }

  private handleAnnouncement(socket: Bun.ServerWebSocket<SocketData>, message: AgentMessage): void {
    const ws = socket as unknown as Bun.ServerWebSocket<AgentSocketData>
    if (message.type !== 'announce') return
    if (message.machineId !== ws.data.machineId) {
      this.sendAgent(ws, {
        type: 'error',
        code: 'machine_mismatch',
        message: 'Announced machine identity does not match the authenticated credential',
        fatal: true,
      })
      ws.close(4008, 'machine mismatch')
      return
    }
    if (message.protocolVersion !== PROTOCOL_VERSION) {
      this.sendAgent(ws, {
        type: 'error',
        code: 'protocol_mismatch',
        message: `Agent protocol ${message.protocolVersion} is not compatible with server protocol ${PROTOCOL_VERSION}`,
        fatal: true,
      })
      ws.close(4006, 'protocol mismatch')
      return
    }
    const now = Date.now()
    ws.data.announced = true
    ws.data.bootId = message.bootId
    ws.data.sessionId = message.sessionId
    ws.data.lastSeq = message.seq
    ws.data.lastPersistedAt = now
    const machine = this.machines.getRow(ws.data.machineId)
    if (!machine) {
      ws.close(4004, 'machine not found')
      return
    }
    if (
      machine.status === 'pending' ||
      machine.status === 'disabled' ||
      !machine.monitoringEnabled
    ) {
      this.sendAgent(ws, {
        type: 'error',
        code: 'unauthorized',
        message:
          machine.status === 'pending'
            ? 'Machine is awaiting administrator approval'
            : 'Machine monitoring is disabled',
        fatal: true,
      })
      ws.close(4003, 'machine not approved')
      return
    }
    this.machines.recordAnnouncement(
      machine.id,
      {
        bootId: message.bootId,
        sessionId: message.sessionId,
        hostname: message.hostname,
        agentVersion: message.agentVersion,
        protocolVersion: message.protocolVersion,
        capabilities: message.capabilities ?? [],
        os: message.os,
      },
      now,
    )
    this.db
      .update(agentSessions)
      .set({ endedAt: now, endReason: 'replaced' })
      .where(
        and(
          eq(agentSessions.machineId, machine.id),
          isNull(agentSessions.endedAt),
          eq(agentSessions.sessionId, machine.sessionId ?? ''),
        ),
      )
      .run()
    this.db
      .insert(agentSessions)
      .values({
        id: randomUUID(),
        machineId: machine.id,
        sessionId: message.sessionId,
        bootId: message.bootId,
        agentVersion: message.agentVersion,
        protocolVersion: message.protocolVersion,
        startedAt: message.startedAt,
        lastSeenAt: now,
        lastSequence: message.seq,
      })
      .onConflictDoUpdate({
        target: agentSessions.sessionId,
        set: {
          lastSeenAt: now,
          bootId: message.bootId,
          agentVersion: message.agentVersion,
          protocolVersion: message.protocolVersion,
        },
      })
      .run()
    const agentData = ws.data as unknown as AgentSocketData
    agentData.capabilities = message.capabilities ?? []
    this.machines.markOnlineFromPresence(machine.id, now)
    this.telemetry.recordCollectors(machine.id, message.collectors)
    this.recordAnnouncedInterfaces(machine.id, message.interfaces, message.tailscale ?? null, now)
    this.latency.reconcileDefaults()
    this.sendAgent(ws, {
      type: 'hello_ok',
      protocolVersion: PROTOCOL_VERSION,
      serverTime: now,
      machineId: machine.id,
      config: {},
    })
    this.sendLatencyPlan(machine.id)
    if (message.capabilities?.includes('commands')) this.commands.pendingFor(machine.id)
    this.logger.info('agent.connected', {
      machineId: machine.id,
      agentVersion: message.agentVersion,
      sessionId: message.sessionId,
      bootId: message.bootId,
    })
  }

  private sendLatencyPlan(machineId: string): void {
    const socket = this.agentSockets.get(machineId)
    if (!socket?.data.capabilities.includes('latency')) return
    const plan = this.latency.planFor(machineId)
    this.sendAgent(socket, {
      type: 'latency_plan',
      revision: plan.revision,
      targets: plan.targets,
    })
  }

  private recordAnnouncedInterfaces(
    machineId: string,
    interfaces: Array<{
      name: string
      classification: string
      addresses: string[]
      speedMbps: number | null
      linkUp: boolean | null
    }>,
    tailscale: { dnsName?: string | null } | null,
    at: number,
  ): void {
    const machineAddresses = new Set<string>()
    const publicClasses = new Set(['ethernet', 'public-vps', 'wireless', 'tailscale'])
    for (const iface of interfaces) {
      if (publicClasses.has(iface.classification)) {
        for (const address of iface.addresses) {
          const value = address.split('/')[0]?.replace(/%.*$/, '') ?? ''
          if (!value || value === '127.0.0.1' || value === '::1' || value.startsWith('fe80:'))
            continue
          machineAddresses.add(value)
        }
      }
      const existing = this.db
        .select()
        .from(networkInterfaces)
        .where(
          and(eq(networkInterfaces.machineId, machineId), eq(networkInterfaces.name, iface.name)),
        )
        .get()
      if (existing) {
        this.db
          .update(networkInterfaces)
          .set({
            classification: iface.classification,
            addresses: iface.addresses,
            speedMbps: iface.speedMbps,
            linkUp: iface.linkUp,
            lastSeenAt: at,
          })
          .where(
            and(eq(networkInterfaces.machineId, machineId), eq(networkInterfaces.name, iface.name)),
          )
          .run()
      } else {
        this.db
          .insert(networkInterfaces)
          .values({
            machineId,
            name: iface.name,
            classification: iface.classification,
            addresses: iface.addresses,
            speedMbps: iface.speedMbps,
            linkUp: iface.linkUp,
            monitored: true,
            accounting: false,
            lastSeenAt: at,
          })
          .run()
      }
    }
    const updates: { ipAddresses?: string[]; tailscaleDnsName?: string; updatedAt: number } = {
      updatedAt: at,
    }
    if (machineAddresses.size > 0) updates.ipAddresses = [...machineAddresses].slice(0, 32)
    if (tailscale?.dnsName) updates.tailscaleDnsName = tailscale.dnsName
    if (updates.ipAddresses || updates.tailscaleDnsName) {
      this.db.update(machines).set(updates).where(eq(machines.id, machineId)).run()
      this.bus.emit('machine.changed', { machineId })
    }
  }

  private handleDashboardMessage(
    socket: Bun.ServerWebSocket<SocketData>,
    raw: string | Buffer,
  ): void {
    const ws = socket as unknown as Bun.ServerWebSocket<DashboardSocketData>
    if (raw.length > DASHBOARD_MESSAGE_MAX_BYTES) {
      ws.close(4009, 'message too large')
      return
    }
    const now = Date.now()
    if (now - ws.data.windowStart > 10_000) {
      ws.data.windowStart = now
      ws.data.windowCount = 0
    }
    ws.data.windowCount += 1
    if (ws.data.windowCount > 100) {
      this.sendDashboard(ws, { type: 'error', code: 'rate_limited', message: 'Too many messages' })
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8'))
    } catch {
      this.sendDashboard(ws, { type: 'error', code: 'invalid_message', message: 'Invalid JSON' })
      return
    }
    const result = DashboardClientMessageSchema.safeParse(parsed)
    if (!result.success) {
      this.sendDashboard(ws, { type: 'error', code: 'invalid_message', message: 'Invalid message' })
      return
    }
    const message = result.data
    if (message.type === 'subscribe') {
      ws.data.subscriptions = message.machineIds ? new Set(message.machineIds) : null
    } else if (message.type === 'resync') {
      this.sendSnapshot(ws)
    } else {
      this.sendDashboard(ws, { type: 'pong', serverTime: now })
    }
  }

  private sendSnapshot(socket: Bun.ServerWebSocket<SocketData>): void {
    const ws = socket as unknown as Bun.ServerWebSocket<DashboardSocketData>
    this.sendDashboard(ws, {
      type: 'snapshot',
      serverTime: Date.now(),
      machines: this.machines.listSummaries(),
      incidents: this.incidents.active(),
    })
  }

  private touchSession(sessionId: string | null, sequence: number, now: number): void {
    if (!sessionId) return
    this.db
      .update(agentSessions)
      .set({ lastSeenAt: now, lastSequence: sequence })
      .where(eq(agentSessions.sessionId, sessionId))
      .run()
  }

  private sendAgent(socket: Bun.ServerWebSocket<SocketData>, message: unknown): void {
    const ws = socket as unknown as Bun.ServerWebSocket<AgentSocketData>
    this.safeSend(ws, message)
  }

  private sendDashboard(socket: Bun.ServerWebSocket<SocketData>, message: unknown): void {
    const ws = socket as unknown as Bun.ServerWebSocket<DashboardSocketData>
    this.safeSend(ws, message)
  }

  private safeSend(
    ws: Bun.ServerWebSocket<AgentSocketData> | Bun.ServerWebSocket<DashboardSocketData>,
    message: unknown,
  ): void {
    try {
      const buffered =
        typeof (ws as unknown as { getBufferedAmount?: () => number }).getBufferedAmount ===
        'function'
          ? (ws as unknown as { getBufferedAmount: () => number }).getBufferedAmount()
          : 0
      if (buffered > MAX_QUEUED_BYTES) {
        ws.close(1013, 'client too slow')
        return
      }
      ws.send(JSON.stringify(message))
    } catch (error) {
      this.logger.warn('websocket.send.failed', {
        error: error instanceof Error ? error.message : String(error),
      })
      try {
        ws.close(1011, 'send failed')
      } catch {}
    }
  }
}
