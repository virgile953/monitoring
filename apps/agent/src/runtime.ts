import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import {
  collectBootId,
  collectContainers,
  collectCpu,
  collectDisks,
  collectFilesystems,
  collectGpus,
  collectHardware,
  collectMemory,
  collectNetwork,
  collectProcesses,
  collectServices,
  collectSystem,
  collectTailscale,
  collectTemperatures,
  collectUpdates,
  dockerAvailable,
  hardwareSummary,
} from '@monitoring/collectors'
import {
  AGENT_MESSAGE_MAX_BYTES,
  type Announcement,
  type CollectorConfig,
  type CollectorState,
  type Container,
  type CpuSample,
  type DiskSample,
  type FilesystemSample,
  type GpuSample,
  type HardwareInventory,
  type LatencyMeasurementReport,
  type LatencyPlanTarget,
  type MemorySample,
  type NetworkInterfaceSample,
  type ProcessSample,
  type ServerCommand,
  ServerToAgentMessageSchema,
  type Service,
  type SystemInventory,
  type TailscaleInfo,
  type TemperatureSample,
  type Updates,
} from '@monitoring/protocol'
import {
  backoffDelay,
  type CollectorKey,
  type DEFAULT_COLLECTION_INTERVALS,
  INTERVAL_BOUNDS,
  PROTOCOL_VERSION,
} from '@monitoring/shared'
import { type AgentConfig, collectionInterval, heartbeatInterval } from './config.ts'
import { websocketUrl } from './enrollment.ts'
import { log } from './log.ts'
import { AGENT_VERSION } from './version.ts'

const ALL_COLLECTORS: CollectorKey[] = [
  'cpu',
  'memory',
  'network',
  'diskio',
  'filesystem',
  'docker',
  'systemd',
  'temperature',
  'hardware',
  'updates',
  'gpu',
  'tailscale',
  'processes',
]

interface TelemetryItem {
  seq: number
  observedAt: number
  snapshot: {
    cpu: CpuSample
    memory: MemorySample
    uptimeSeconds: number
    processCount: number | null
    filesystems: FilesystemSample[]
    disks: DiskSample[]
    network: NetworkInterfaceSample[]
    temperatures: TemperatureSample[]
    gpus?: GpuSample[]
  }
}

export class AgentRuntime {
  private config: AgentConfig
  private socket: WebSocket | null = null
  private connected = false
  private announced = false
  private stopping = false
  private reconnectAttempt = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private announceTimer: ReturnType<typeof setTimeout> | null = null
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private loopGeneration = 0
  private ackTimer: ReturnType<typeof setTimeout> | null = null
  private seq = 0
  private outstandingSeq: number | null = null
  private readonly queue: TelemetryItem[] = []
  private droppedSamples = 0
  private bootId = 'unknown'
  private readonly sessionId = randomUUID()
  private readonly startedAt = Date.now()
  private system: SystemInventory | null = null
  private hardware: HardwareInventory | null = null
  private tailscale: TailscaleInfo | null = null
  private cpu: CpuSample | null = null
  private memory: MemorySample | null = null
  private filesystems: FilesystemSample[] = []
  private disks: DiskSample[] = []
  private network: NetworkInterfaceSample[] = []
  private temperatures: TemperatureSample[] = []
  private gpus: GpuSample[] = []
  private containers: Container[] = []
  private services: Service[] = []
  private updates: Updates | null = null
  private processes: ProcessSample[] = []
  private processObservedAt = 0
  private processTotal = 0
  private readonly telemetryAcks = new Set<number>()
  private readonly collectors = new Map<string, CollectorState>()
  private readonly enabled = new Set<string>(ALL_COLLECTORS)
  private statusDirty = false
  private latencyTargets: LatencyPlanTarget[] = []
  private latencyRevision = ''
  private readonly latencyDue = new Map<string, number>()
  private readonly latencyReports: LatencyMeasurementReport[] = []
  private readonly commandInFlight = new Set<string>()

  constructor(config: AgentConfig) {
    this.config = config
    for (const key of ALL_COLLECTORS) {
      this.collectors.set(key, {
        key,
        available: false,
        detail: 'Awaiting first collection',
        lastSuccessAt: null,
        lastErrorAt: null,
        lastError: null,
      })
    }
    if (config.enabledCollectors) {
      this.enabled.clear()
      for (const key of config.enabledCollectors) this.enabled.add(key)
    }
    if (!config.dockerEnabled) this.collectors.get('docker')!.available = false
  }

  async start(): Promise<void> {
    if (!this.config.machineId || !this.config.credential) {
      throw new Error('Agent is not enrolled')
    }
    this.bootId = await collectBootId()
    const [system, hardware, tailscale] = await Promise.all([
      collectSystem().catch(() => null),
      collectHardware().catch(() => null),
      collectTailscale().catch(() => null),
    ])
    if (!system || !hardware) throw new Error('Unable to collect base system inventory')
    this.system = system
    this.hardware = hardware
    this.tailscale = tailscale
    log.info('agent starting', {
      machineId: this.config.machineId,
      bootId: this.bootId,
      sessionId: this.sessionId,
      version: AGENT_VERSION,
    })
    this.restartLoops()
    this.connect()
  }

  async stop(reason: 'service-stop' | 'signal' | 'manual' | 'system' = 'signal'): Promise<void> {
    if (this.stopping) return
    this.stopping = true
    this.stopLoops()
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    if (this.announceTimer) clearTimeout(this.announceTimer)
    if (this.ackTimer) clearTimeout(this.ackTimer)
    if (this.socket && this.connected) {
      try {
        this.socket.send(
          JSON.stringify({
            type: 'shutdown',
            seq: this.nextSeq(),
            bootId: this.bootId,
            sessionId: this.sessionId,
            at: Date.now(),
            reason,
          }),
        )
        await Bun.sleep(150)
      } catch {}
      try {
        this.socket.close(1000, 'agent shutdown')
      } catch {}
    }
    log.info('agent stopped', { reason })
  }

  private restartLoops(): void {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    this.loopGeneration += 1
    this.startLoop('heartbeat', heartbeatInterval(this.config), () => this.sendHeartbeat())
    this.startLoop('snapshot', this.snapshotInterval(), () => this.emitSnapshot())
    if (this.enabled.has('cpu')) {
      this.startLoop('cpu', this.intervalFor('cpu'), () => this.collectCpuSample())
    }
    if (this.enabled.has('memory')) {
      this.startLoop('memory', this.intervalFor('memory'), () => this.collectMemorySample())
    }
    if (this.enabled.has('network')) {
      this.startLoop('network', this.intervalFor('network'), () => this.collectNetworkSample())
    }
    if (this.enabled.has('diskio')) {
      this.startLoop('diskio', this.intervalFor('diskio'), () => this.collectDiskSample())
    }
    if (this.enabled.has('filesystem')) {
      this.startLoop('filesystem', this.intervalFor('filesystem'), () =>
        this.collectFilesystemsSample(),
      )
    }
    if (this.enabled.has('temperature')) {
      this.startLoop('temperature', this.intervalFor('temperature'), () =>
        this.collectTemperatureSample(),
      )
    }
    if (this.enabled.has('processes')) {
      this.startLoop('processes', this.intervalFor('processes'), () => this.collectProcessSample())
    }
    if (this.enabled.has('gpu')) {
      this.startLoop('gpu', this.intervalFor('gpu'), () => this.collectGpuSample())
    }
    if (this.enabled.has('docker') && this.config.dockerEnabled) {
      this.startLoop('docker', this.intervalFor('docker'), () => this.collectContainerSample())
    }
    if (this.enabled.has('systemd')) {
      this.startLoop('systemd', this.intervalFor('systemd'), () => this.collectServiceSample())
    }
    if (this.enabled.has('updates') && this.config.updatesEnabled) {
      this.startLoop('updates', this.intervalFor('updates'), () => this.collectUpdateSample())
    }
    if (this.enabled.has('hardware')) {
      this.startLoop('hardware', this.intervalFor('hardware'), () => this.refreshInventory(), false)
    }
    if (this.enabled.has('tailscale')) {
      this.startLoop(
        'tailscale',
        this.intervalFor('tailscale'),
        () => this.refreshTailscale(),
        false,
      )
    }
    this.startLoop(
      'latency',
      5_000,
      async () => {
        await this.runDueLatencyProbes()
      },
      false,
    )
  }

  private intervalFor(key: keyof typeof DEFAULT_COLLECTION_INTERVALS): number {
    const value = collectionInterval(this.config, key)
    return Math.min(Math.max(value, INTERVAL_BOUNDS.min), INTERVAL_BOUNDS.max)
  }

  private snapshotInterval(): number {
    return Math.max(2_000, Math.min(this.intervalFor('cpu'), this.intervalFor('memory')))
  }

  private startLoop(
    name: string,
    intervalMs: number,
    task: () => Promise<void> | void,
    immediate = true,
  ): void {
    const generation = this.loopGeneration
    const tick = async () => {
      if (generation !== this.loopGeneration || this.stopping) return
      try {
        await task()
      } catch (error) {
        log.error('scheduled task failed', { task: name, error: (error as Error).message })
      }
      if (generation === this.loopGeneration && !this.stopping) {
        this.timers.set(name, setTimeout(tick, intervalMs))
      }
    }
    this.timers.set(name, setTimeout(tick, immediate ? 0 : intervalMs))
  }

  private stopLoops(): void {
    this.loopGeneration += 1
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
  }

  private async collectCpuSample(): Promise<void> {
    await this.collect('cpu', async () => {
      this.cpu = await collectCpu()
    })
  }

  private async collectMemorySample(): Promise<void> {
    await this.collect('memory', async () => {
      this.memory = await collectMemory()
    })
  }

  private async collectNetworkSample(): Promise<void> {
    await this.collect('network', async () => {
      this.network = await collectNetwork()
    })
  }

  private async collectDiskSample(): Promise<void> {
    await this.collect('diskio', async () => {
      this.disks = await collectDisks()
    })
  }

  private async collectFilesystemsSample(): Promise<void> {
    await this.collect('filesystem', async () => {
      this.filesystems = await collectFilesystems()
    })
  }

  private async collectTemperatureSample(): Promise<void> {
    await this.collect('temperature', async () => {
      this.temperatures = await collectTemperatures()
    })
  }

  private async collectProcessSample(): Promise<void> {
    await this.collect('processes', async () => {
      const collection = await collectProcesses()
      this.processes = collection.processes
      this.processObservedAt = collection.observedAt
      this.processTotal = collection.totalProcessCount
      this.sendProcesses()
    })
  }

  private async collectGpuSample(): Promise<void> {
    await this.collect('gpu', async () => {
      this.gpus = await collectGpus()
    })
  }

  private async collectContainerSample(): Promise<void> {
    if (!this.config.dockerEnabled) return
    if (!(await dockerAvailable())) {
      this.markUnavailable('docker', 'Docker socket is not available')
      return
    }
    await this.collect('docker', async () => {
      this.containers = await collectContainers()
    })
  }

  private async collectServiceSample(): Promise<void> {
    await this.collect('systemd', async () => {
      this.services = await collectServices(this.config.monitoredServices ?? [])
    })
  }

  private async collectUpdateSample(): Promise<void> {
    if (!this.config.updatesEnabled) return
    await this.collect('updates', async () => {
      this.updates = await collectUpdates()
    })
    if (this.updates && this.connected && this.announced) {
      this.sendMessage({
        type: 'updates',
        seq: this.nextSeq(),
        bootId: this.bootId,
        sessionId: this.sessionId,
        observedAt: Date.now(),
        updates: this.updates,
      })
    }
  }

  private async collect(key: CollectorKey, task: () => Promise<void>): Promise<void> {
    try {
      await task()
      this.markSuccess(key)
    } catch (error) {
      this.markFailure(key, error)
      log.warn('collector failed', { collector: key, error: (error as Error).message })
    }
  }

  private markSuccess(key: CollectorKey): void {
    const state = this.collectors.get(key)
    if (!state) return
    const changed = !state.available || Boolean(state.lastError)
    state.available = true
    state.detail = null
    state.lastSuccessAt = Date.now()
    state.lastError = null
    if (changed) this.queueCollectorStatus()
  }

  private markUnavailable(key: CollectorKey, detail: string): void {
    const state = this.collectors.get(key)
    if (!state) return
    const changed = state.available || state.detail !== detail
    state.available = false
    state.detail = detail
    if (changed) {
      log.info('collector unavailable', { collector: key, detail })
      this.queueCollectorStatus()
    }
  }

  private markFailure(key: CollectorKey, error: unknown): void {
    const state = this.collectors.get(key)
    if (!state) return
    state.available = false
    state.lastErrorAt = Date.now()
    state.lastError = String((error as Error)?.message ?? error).slice(0, 500)
    this.queueCollectorStatus()
  }

  private queueCollectorStatus(): void {
    this.statusDirty = true
    if (this.connected && this.announced) this.sendCollectorStatus()
  }

  private sendCollectorStatus(): void {
    if (!this.connected || !this.announced) return
    this.statusDirty = false
    this.sendMessage({
      type: 'collector_status',
      seq: this.nextSeq(),
      bootId: this.bootId,
      sessionId: this.sessionId,
      observedAt: Date.now(),
      collectors: [...this.collectors.values()].filter((state) => this.enabled.has(state.key)),
    })
  }

  private async refreshInventory(): Promise<void> {
    await this.collect('hardware', async () => {
      const [hardware, system] = await Promise.all([collectHardware(), collectSystem()])
      this.hardware = hardware
      this.system = system
      this.sendInventory()
    })
  }

  private async refreshTailscale(): Promise<void> {
    await this.collect('tailscale', async () => {
      this.tailscale = await collectTailscale()
      if (!this.tailscale)
        this.markUnavailable('tailscale', 'Tailscale is not installed or not running')
      else this.sendInventory()
    })
  }

  private sendInventory(): void {
    if (!this.connected || !this.announced || !this.hardware || !this.system) return
    this.sendMessage({
      type: 'inventory',
      seq: this.nextSeq(),
      bootId: this.bootId,
      sessionId: this.sessionId,
      observedAt: Date.now(),
      inventory: {
        hardware: this.hardware,
        system: this.system,
        collectedAt: Date.now(),
      },
      tailscale: this.tailscale,
    })
  }

  private sendHeartbeat(): void {
    if (!this.connected || !this.announced) return
    void this.uptimeSeconds().then((uptimeSeconds) => {
      if (!this.connected || !this.announced) return
      this.sendMessage({
        type: 'heartbeat',
        seq: this.nextSeq(),
        bootId: this.bootId,
        sessionId: this.sessionId,
        sentAt: Date.now(),
        uptimeSeconds,
      })
    })
  }

  private async emitSnapshot(): Promise<void> {
    if (!this.cpu || !this.memory) return
    const uptimeSeconds = await this.uptimeSeconds()
    if (uptimeSeconds === null) return
    const temperatureMaxC = this.temperatures.length
      ? Math.max(...this.temperatures.map((sample) => sample.celsius))
      : null
    const cpu: CpuSample = { ...this.cpu, temperatureMaxC }
    const item: TelemetryItem = {
      seq: this.nextSeq(),
      observedAt: Date.now(),
      snapshot: {
        cpu,
        memory: this.memory,
        uptimeSeconds,
        processCount: this.system?.processCount ?? null,
        filesystems: this.filesystems,
        disks: this.disks,
        network: this.network,
        temperatures: this.temperatures,
        ...(this.gpus.length ? { gpus: this.gpus } : {}),
      },
    }
    this.queue.push(item)
    if (this.queue.length > this.config.bufferLimit) {
      this.queue.shift()
      this.droppedSamples += 1
    }
    this.flushQueue()
  }

  private async uptimeSeconds(): Promise<number | null> {
    try {
      const raw = await readFile('/proc/uptime', 'utf8')
      const value = Number.parseFloat(raw.split(' ')[0] ?? '')
      return Number.isFinite(value) ? Math.floor(value) : null
    } catch {
      return null
    }
  }

  private flushQueue(): void {
    if (!this.connected || !this.announced || this.outstandingSeq !== null) return
    if (this.queue.length === 0) return
    const batch: TelemetryItem[] = []
    for (const item of this.queue.slice(0, 120)) {
      const candidate = [...batch, item]
      const size = JSON.stringify({
        type: 'telemetry_batch',
        bootId: this.bootId,
        sessionId: this.sessionId,
        items: candidate.map((entry) => ({
          seq: entry.seq,
          observedAt: entry.observedAt,
          snapshot: entry.snapshot,
        })),
      }).length
      if (size > AGENT_MESSAGE_MAX_BYTES * 0.8 && batch.length > 0) break
      batch.push(item)
    }
    const last = batch[batch.length - 1]
    if (!last) return
    this.outstandingSeq = last.seq
    this.telemetryAcks.add(last.seq)
    if (this.ackTimer) clearTimeout(this.ackTimer)
    this.ackTimer = setTimeout(() => {
      if (this.outstandingSeq !== null && this.socket) {
        log.warn('telemetry acknowledgement timed out; reconnecting', { seq: this.outstandingSeq })
        this.outstandingSeq = null
        try {
          this.socket.close(4002, 'ack timeout')
        } catch {}
      }
    }, 15_000)
    this.sendMessage({
      type: 'telemetry_batch',
      bootId: this.bootId,
      sessionId: this.sessionId,
      items: batch.map((item) => ({
        seq: item.seq,
        observedAt: item.observedAt,
        snapshot: item.snapshot,
      })),
    })
    if (this.droppedSamples > 0) {
      log.warn('telemetry buffer overflow', { droppedSamples: this.droppedSamples })
      this.droppedSamples = 0
    }
  }

  private handleAck(ackSeq: number): void {
    const telemetryAck = this.telemetryAcks.delete(ackSeq)
    if (telemetryAck && this.outstandingSeq !== null && ackSeq === this.outstandingSeq) {
      this.outstandingSeq = null
      if (this.ackTimer) clearTimeout(this.ackTimer)
      this.ackTimer = null
    }
    if (!telemetryAck) return
    while (this.queue.length && (this.queue[0]?.seq ?? 0) <= ackSeq) this.queue.shift()
    this.flushQueue()
  }

  private nextSeq(): number {
    this.seq += 1
    return this.seq
  }

  private sendMessage(message: unknown): void {
    if (!this.socket) return
    const payload = JSON.stringify(message)
    if (payload.length > AGENT_MESSAGE_MAX_BYTES) {
      log.warn('refusing to send oversized message', { length: payload.length })
      return
    }
    try {
      this.socket.send(payload)
    } catch (error) {
      log.warn('websocket send failed', { error: (error as Error).message })
    }
  }

  private connect(): void {
    if (this.stopping) return
    let url: string
    try {
      url = websocketUrl(this.config.serverUrl)
    } catch {
      log.error('invalid server URL', { serverUrl: this.config.serverUrl })
      return
    }
    log.info('connecting to server', { url, attempt: this.reconnectAttempt })
    let socket: WebSocket
    try {
      socket = new WebSocket(url, {
        headers: { Authorization: `Bearer ${this.config.credential}` },
        tls: this.config.allowInsecureTls ? { rejectUnauthorized: false } : undefined,
      } as never)
    } catch (error) {
      log.error('websocket connection failed', { error: (error as Error).message })
      this.scheduleReconnect()
      return
    }
    this.socket = socket
    socket.addEventListener('open', () => this.handleOpen(socket))
    socket.addEventListener('message', (event) => this.handleMessage(event.data))
    socket.addEventListener('close', (event) => this.handleClose(socket, event.code, event.reason))
    socket.addEventListener('error', () => {
      log.warn('websocket error')
    })
  }

  private handleOpen(socket: WebSocket): void {
    if (this.socket !== socket) return
    this.connected = true
    this.announced = false
    this.outstandingSeq = null
    this.telemetryAcks.clear()
    if (this.ackTimer) clearTimeout(this.ackTimer)
    this.ackTimer = null
    const hardware = this.hardware
    const system = this.system
    if (!hardware || !system) {
      socket.close(1000, 'inventory unavailable')
      return
    }
    const announcement: Announcement = {
      type: 'announce',
      seq: this.nextSeq(),
      protocolVersion: PROTOCOL_VERSION,
      agentVersion: AGENT_VERSION,
      machineId: this.config.machineId as string,
      bootId: this.bootId,
      sessionId: this.sessionId,
      hostname: system.hostname,
      startedAt: this.startedAt,
      os: {
        distribution: system.distribution,
        distributionVersion: system.distributionVersion,
        kernel: system.kernel,
        arch: system.arch,
      },
      hardwareSummary: hardwareSummary(hardware),
      collectors: [...this.collectors.values()].filter((state) => this.enabled.has(state.key)),
      interfaces: this.network.map((sample) => ({
        name: sample.interface,
        classification: sample.classification,
        addresses: sample.addresses,
        speedMbps: sample.speedMbps,
        linkUp: sample.linkUp,
      })),
      tailscale: this.tailscale,
      capabilities: ['commands', 'latency', 'wol-relay'],
    }
    this.sendMessage(announcement)
    if (this.announceTimer) clearTimeout(this.announceTimer)
    this.announceTimer = setTimeout(() => {
      if (!this.announced && this.socket === socket) {
        log.warn('server did not acknowledge announcement')
        socket.close(4000, 'announcement timeout')
      }
    }, 15_000)
  }

  private handleMessage(data: unknown): void {
    let parsed: unknown
    try {
      const text =
        typeof data === 'string'
          ? data
          : data instanceof ArrayBuffer
            ? new TextDecoder().decode(data)
            : String(data)
      parsed = JSON.parse(text)
    } catch {
      log.warn('received invalid JSON from server')
      return
    }
    const result = ServerToAgentMessageSchema.safeParse(parsed)
    if (!result.success) {
      log.warn('received invalid server message', { issue: result.error.issues[0]?.message })
      return
    }
    const message = result.data
    switch (message.type) {
      case 'hello_ok': {
        this.announced = true
        this.reconnectAttempt = 0
        if (this.announceTimer) clearTimeout(this.announceTimer)
        this.applyServerConfig(message.config)
        log.info('announced to server', { machineId: message.machineId })
        if (this.statusDirty) this.sendCollectorStatus()
        else this.sendCollectorStatus()
        this.sendInventory()
        if (this.updates) {
          this.sendMessage({
            type: 'updates',
            seq: this.nextSeq(),
            bootId: this.bootId,
            sessionId: this.sessionId,
            observedAt: Date.now(),
            updates: this.updates,
          })
        }
        if (this.containers.length) {
          this.sendMessage({
            type: 'containers',
            seq: this.nextSeq(),
            bootId: this.bootId,
            sessionId: this.sessionId,
            observedAt: Date.now(),
            containers: this.containers,
          })
        }
        if (this.services.length) {
          this.sendMessage({
            type: 'services',
            seq: this.nextSeq(),
            bootId: this.bootId,
            sessionId: this.sessionId,
            observedAt: Date.now(),
            services: this.services,
          })
        }
        if (this.processes.length) this.sendProcesses()
        this.flushQueue()
        this.flushLatencyReports()
        break
      }
      case 'ack':
        this.handleAck(message.ackSeq)
        break
      case 'config':
        this.applyServerConfig(message.config)
        break
      case 'command':
        void this.handleCommand(message)
        break
      case 'latency_plan':
        this.applyLatencyPlan(message.targets, message.revision)
        break
      case 'error':
        log.error('server reported error', { code: message.code, message: message.message })
        if (message.fatal) this.shutdownForFatal(message.code, message.message)
        break
      case 'revoked':
        log.error('machine credential revoked', { reason: message.reason })
        void this.stop('manual')
        break
    }
  }

  private async handleCommand(message: ServerCommand): Promise<void> {
    if (this.commandInFlight.has(message.requestId)) return
    if (message.deadline < Date.now()) {
      this.sendCommandResult(message.requestId, false, null, 'Command deadline expired')
      return
    }
    if (this.commandInFlight.size >= 4) {
      this.sendCommandResult(
        message.requestId,
        false,
        null,
        'Agent command concurrency limit reached',
      )
      return
    }
    this.commandInFlight.add(message.requestId)
    let ok = true
    let error: string | null = null
    let result: Record<string, unknown> | null = null
    try {
      switch (message.command) {
        case 'refresh_inventory':
          await this.refreshInventory()
          this.sendInventory()
          result = { refreshed: true }
          break
        case 'refresh_collectors':
          this.sendCollectorStatus()
          result = { collectors: this.collectors.size }
          break
        case 'refresh_services':
          await this.collectServiceSample()
          this.sendServices()
          result = { services: this.services.length }
          break
        case 'refresh_containers':
          await this.collectContainerSample()
          this.sendContainers()
          result = { containers: this.containers.length, dockerEnabled: this.config.dockerEnabled }
          break
        case 'refresh_updates':
          await this.collectUpdateSample()
          result = { updates: this.updates }
          break
        case 'latency_refresh': {
          const count = await this.runDueLatencyProbes(true)
          result = { targets: count }
          break
        }
      }
    } catch (commandError) {
      ok = false
      error = String((commandError as Error)?.message ?? commandError).slice(0, 500)
    } finally {
      this.commandInFlight.delete(message.requestId)
      this.sendCommandResult(message.requestId, ok, result, error)
    }
  }

  private sendCommandResult(
    requestId: string,
    ok: boolean,
    result: Record<string, unknown> | null,
    error: string | null,
  ): void {
    if (!this.connected || !this.announced) return
    this.sendMessage({
      type: 'command_result',
      bootId: this.bootId,
      sessionId: this.sessionId,
      requestId,
      ok,
      completedAt: Date.now(),
      error,
      result,
    })
  }

  private sendServices(): void {
    if (!this.connected || !this.announced) return
    this.sendMessage({
      type: 'services',
      seq: this.nextSeq(),
      bootId: this.bootId,
      sessionId: this.sessionId,
      observedAt: Date.now(),
      services: this.services,
    })
  }

  private sendContainers(): void {
    if (!this.connected || !this.announced) return
    this.sendMessage({
      type: 'containers',
      seq: this.nextSeq(),
      bootId: this.bootId,
      sessionId: this.sessionId,
      observedAt: Date.now(),
      containers: this.containers,
    })
  }

  private sendProcesses(): void {
    if (!this.connected || !this.announced || !this.processes.length) return
    this.sendMessage({
      type: 'processes',
      seq: this.nextSeq(),
      bootId: this.bootId,
      sessionId: this.sessionId,
      observedAt: this.processObservedAt || Date.now(),
      totalProcessCount: this.processTotal,
      processes: this.processes,
    })
  }

  private applyLatencyPlan(targets: LatencyPlanTarget[], revision: string): void {
    if (revision === this.latencyRevision) return
    this.latencyRevision = revision
    const now = Date.now()
    const keys = new Set<string>()
    this.latencyTargets = targets.slice(0, 64)
    for (const target of this.latencyTargets) {
      const key = `${target.targetMachineId}:${target.method}:${target.address}:${target.port ?? ''}`
      keys.add(key)
      if (!this.latencyDue.has(key)) {
        const offset = target.offsetSeconds % Math.max(30, target.intervalSeconds)
        this.latencyDue.set(key, now + offset * 1000)
      }
    }
    for (const key of this.latencyDue.keys()) {
      if (!keys.has(key)) this.latencyDue.delete(key)
    }
    log.info('latency plan applied', { revision, targets: this.latencyTargets.length })
  }

  private nextLatencyKey(target: LatencyPlanTarget): string {
    return `${target.targetMachineId}:${target.method}:${target.address}:${target.port ?? ''}`
  }

  private async runDueLatencyProbes(force = false): Promise<number> {
    const now = Date.now()
    const due = this.latencyTargets
      .filter((target) => {
        const key = this.nextLatencyKey(target)
        return force || (this.latencyDue.get(key) ?? 0) <= now
      })
      .slice(0, force ? 16 : 3)
    if (!due.length) return 0
    for (const target of due) {
      this.latencyDue.set(
        this.nextLatencyKey(target),
        now + Math.max(30, target.intervalSeconds) * 1000,
      )
    }
    const measurements = await Promise.all(due.map((target) => this.probeLatency(target)))
    const report: LatencyMeasurementReport = {
      targetMachineId: '',
      transport: 'tailscale',
      method: 'tcp',
      address: '',
      observedAt: 0,
      minRttMs: null,
      avgRttMs: null,
      maxRttMs: null,
      jitterMs: null,
      packetLossPct: null,
      probeCount: 0,
      successCount: 0,
      reachable: false,
      directConnection: null,
      relayed: null,
      error: null,
      ...measurements[0],
    }
    void report
    this.latencyReports.push(...measurements)
    if (this.latencyReports.length > 64) {
      this.latencyReports.splice(0, this.latencyReports.length - 64)
    }
    this.flushLatencyReports()
    return measurements.length
  }

  private flushLatencyReports(): void {
    if (!this.connected || !this.announced || !this.latencyReports.length) return
    const measurements = this.latencyReports.splice(0, 64)
    this.sendMessage({
      type: 'latency_report',
      bootId: this.bootId,
      sessionId: this.sessionId,
      batchId: randomUUID(),
      observedAt: Date.now(),
      measurements,
    })
  }

  private async probeLatency(target: LatencyPlanTarget): Promise<LatencyMeasurementReport> {
    const base = {
      targetMachineId: target.targetMachineId,
      transport: target.transport,
      method: target.method,
      address: target.address,
      observedAt: Date.now(),
      minRttMs: null as number | null,
      avgRttMs: null as number | null,
      maxRttMs: null as number | null,
      jitterMs: null as number | null,
      packetLossPct: null as number | null,
      probeCount: 3,
      successCount: 0,
      reachable: false,
      directConnection: null as boolean | null,
      relayed: null as boolean | null,
      error: null as string | null,
    }
    try {
      if (target.method === 'tcp') {
        if (!target.port) return { ...base, error: 'unsupported: TCP port is not configured' }
        const samples: number[] = []
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const value = await this.tcpProbe(target.address, target.port)
          if (value !== null) samples.push(value)
        }
        return {
          ...base,
          observedAt: Date.now(),
          minRttMs: samples.length ? Math.min(...samples) : null,
          avgRttMs: samples.length
            ? samples.reduce((sum, value) => sum + value, 0) / samples.length
            : null,
          maxRttMs: samples.length ? Math.max(...samples) : null,
          jitterMs: jitterOf(samples),
          packetLossPct: ((3 - samples.length) / 3) * 100,
          successCount: samples.length,
          reachable: samples.length > 0,
          error: samples.length ? null : 'TCP connection failed',
        }
      }
      if (target.method === 'icmp') {
        const ping = Bun.which('ping')
        if (!ping) {
          return {
            ...base,
            packetLossPct: null,
            error: 'unsupported: ping executable is unavailable',
          }
        }
        const result = await runProbeCommand(
          [ping, '-n', '-c', '3', '-W', '1', target.address],
          8_000,
        )
        const samples = [...result.output.matchAll(/\btime[=<]([\d.]+)\s*ms/gi)].map((match) =>
          Number(match[1]),
        )
        const loss = Number(
          result.output.match(/([\d.]+)%\s*packet loss/i)?.[1] ?? (samples.length ? 0 : 100),
        )
        return {
          ...base,
          observedAt: Date.now(),
          minRttMs: samples.length ? Math.min(...samples) : null,
          avgRttMs: samples.length
            ? samples.reduce((sum, value) => sum + value, 0) / samples.length
            : null,
          maxRttMs: samples.length ? Math.max(...samples) : null,
          jitterMs: jitterOf(samples),
          packetLossPct: Number.isFinite(loss) ? loss : null,
          successCount: samples.length,
          reachable: samples.length > 0,
          error: samples.length ? null : result.output.trim().slice(0, 200) || 'ICMP probe failed',
        }
      }
      const tailscale = Bun.which('tailscale')
      if (!tailscale) {
        return { ...base, error: 'unsupported: tailscale CLI is unavailable' }
      }
      const result = await runProbeCommand([tailscale, 'ping', '--c', '3', target.address], 10_000)
      const samples = [...result.output.matchAll(/\bin\s+([\d.]+)\s*ms/gi)].map((match) =>
        Number(match[1]),
      )
      const relayed = /\bvia\s+DERP\b/i.test(result.output)
      const direct = samples.length > 0 && /\bvia\s+(?!DERP)[^\s]+/i.test(result.output)
      return {
        ...base,
        observedAt: Date.now(),
        minRttMs: samples.length ? Math.min(...samples) : null,
        avgRttMs: samples.length
          ? samples.reduce((sum, value) => sum + value, 0) / samples.length
          : null,
        maxRttMs: samples.length ? Math.max(...samples) : null,
        jitterMs: jitterOf(samples),
        packetLossPct: ((3 - samples.length) / 3) * 100,
        successCount: samples.length,
        reachable: samples.length > 0,
        directConnection: samples.length ? direct : null,
        relayed: samples.length ? relayed : null,
        error: samples.length
          ? null
          : result.output.trim().slice(0, 200) || 'Tailscale probe failed',
      }
    } catch (error) {
      return { ...base, observedAt: Date.now(), error: (error as Error).message.slice(0, 200) }
    }
  }

  private async tcpProbe(host: string, port: number): Promise<number | null> {
    const start = performance.now()
    return await new Promise<number | null>((resolve) => {
      let finished = false
      const finish = (value: number | null) => {
        if (finished) return
        finished = true
        resolve(value)
      }
      const timeout = setTimeout(() => finish(null), 2_000)
      Bun.connect({
        hostname: host,
        port,
        socket: {
          open(socket) {
            clearTimeout(timeout)
            finish(performance.now() - start)
            try {
              socket.end()
            } catch {}
          },
          error() {
            clearTimeout(timeout)
            finish(null)
          },
          close() {
            clearTimeout(timeout)
            finish(null)
          },
          timeout() {
            clearTimeout(timeout)
            finish(null)
          },
          data() {},
        },
      }).catch(() => {
        clearTimeout(timeout)
        finish(null)
      })
    })
  }

  private applyServerConfig(config: CollectorConfig): void {
    let changed = false
    if (config.intervals) {
      const merged = { ...(this.config.intervals ?? {}) }
      for (const [key, value] of Object.entries(config.intervals)) {
        merged[key] = value
        changed = true
      }
      this.config.intervals = merged
    }
    if (config.enabledCollectors) {
      this.enabled.clear()
      for (const key of config.enabledCollectors) this.enabled.add(key)
      changed = true
    }
    if (config.monitoredServices) {
      this.config.monitoredServices = config.monitoredServices
      changed = true
    }
    if (config.accountingInterfaces) {
      this.config.accountingInterfaces = config.accountingInterfaces
      changed = true
    }
    if (config.dockerEnabled !== undefined) {
      this.config.dockerEnabled = config.dockerEnabled
      changed = true
    }
    if (config.updatesEnabled !== undefined) {
      this.config.updatesEnabled = config.updatesEnabled
      changed = true
    }
    if (changed) {
      log.info('applying server collector configuration')
      this.restartLoops()
    }
  }

  private handleClose(socket: WebSocket, code: number, reason: string): void {
    if (this.socket !== socket) return
    this.socket = null
    this.connected = false
    this.announced = false
    this.outstandingSeq = null
    if (this.ackTimer) clearTimeout(this.ackTimer)
    this.ackTimer = null
    if (this.announceTimer) clearTimeout(this.announceTimer)
    if (this.stopping) return
    if (code === 4003) {
      log.error('agent authentication rejected', { code, reason })
      void this.stop('manual')
      return
    }
    log.warn('connection closed', { code, reason })
    this.scheduleReconnect()
  }

  private shutdownForFatal(code: string, message: string): void {
    log.error('fatal server error, stopping agent', { code, message })
    void this.stop('manual')
  }

  private scheduleReconnect(): void {
    if (this.stopping || this.reconnectTimer) return
    const delay = backoffDelay(this.reconnectAttempt, { baseMs: 1_000, maxMs: 60_000 })
    this.reconnectAttempt += 1
    log.info('reconnect scheduled', { delayMs: delay, attempt: this.reconnectAttempt })
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, delay)
  }
}

function jitterOf(samples: number[]): number | null {
  if (samples.length < 2) return null
  let total = 0
  for (let index = 1; index < samples.length; index += 1) {
    total += Math.abs((samples[index] as number) - (samples[index - 1] as number))
  }
  return total / (samples.length - 1)
}

async function runProbeCommand(
  command: string[],
  timeoutMs: number,
): Promise<{ code: number; output: string }> {
  const child = Bun.spawn(command, { stdout: 'pipe', stderr: 'pipe' })
  const timer = setTimeout(() => child.kill(), timeoutMs)
  const output = await new Response(child.stdout).text()
  const stderr = await new Response(child.stderr).text()
  const code = await child.exited
  clearTimeout(timer)
  return { code, output: `${output}\n${stderr}`.slice(0, 4_000) }
}
