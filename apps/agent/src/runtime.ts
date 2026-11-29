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
  type MemorySample,
  type NetworkInterfaceSample,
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
  private readonly collectors = new Map<string, CollectorState>()
  private readonly enabled = new Set<string>(ALL_COLLECTORS)
  private statusDirty = false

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
    this.startLoops()
    this.connect()
  }

  async stop(reason: 'service-stop' | 'signal' | 'manual' | 'system' = 'signal'): Promise<void> {
    if (this.stopping) return
    this.stopping = true
    this.stopLoops()
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    if (this.announceTimer) clearTimeout(this.announceTimer)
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

  private startLoops(): void {
    this.restartLoops()
    this.startLoop('heartbeat', heartbeatInterval(this.config), () => this.sendHeartbeat())
    this.startLoop('snapshot', this.snapshotInterval(), () => this.emitSnapshot())
  }

  private restartLoops(): void {
    for (const [name, timer] of this.timers) {
      if (name === 'heartbeat' || name === 'snapshot') continue
      clearTimeout(timer)
      this.timers.delete(name)
    }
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
    const cancelled = false
    const tick = async () => {
      if (cancelled || this.stopping) return
      try {
        await task()
      } catch (error) {
        log.error('scheduled task failed', { task: name, error: (error as Error).message })
      }
      if (!cancelled && !this.stopping) {
        this.timers.set(name, setTimeout(tick, intervalMs))
      }
    }
    if (immediate) {
      this.timers.set(name, setTimeout(tick, 0))
    } else {
      this.timers.set(name, setTimeout(tick, intervalMs))
    }
    // Keep a reference for loops that need to be cancelled even before the first tick.
  }

  private stopLoops(): void {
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
    const batch = this.queue.slice(0, 120)
    const last = batch[batch.length - 1]
    if (!last) return
    this.outstandingSeq = last.seq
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
    if (this.outstandingSeq !== null && ackSeq >= this.outstandingSeq) {
      this.outstandingSeq = null
    }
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
        this.flushQueue()
        break
      }
      case 'ack':
        this.handleAck(message.ackSeq)
        break
      case 'config':
        this.applyServerConfig(message.config)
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
