import type {
  Container,
  Inventory,
  ProcessSample,
  Service,
  TelemetrySnapshot,
} from '@monitoring/protocol'

/**
 * Synthetic data used only by the demonstration mode and the simulator.
 * These factories intentionally contain no real host names or infrastructure
 * identifiers; every value is deterministic for a given seed.
 */
export function snapshot(overrides: Partial<TelemetrySnapshot> = {}): TelemetrySnapshot {
  return {
    cpu: {
      usagePct: 10,
      userPct: 5,
      systemPct: 3,
      idlePct: 90,
      iowaitPct: 1,
      stealPct: 0,
      perCorePct: [10],
      load1: 0.5,
      load5: 0.4,
      load15: 0.3,
      frequencyMhz: 3000,
      temperatureMaxC: 45,
      physicalCores: 1,
      logicalCores: 1,
    },
    memory: {
      totalBytes: 8_000_000_000,
      usedBytes: 2_000_000_000,
      availableBytes: 6_000_000_000,
      cachedBytes: 1_000_000_000,
      buffersBytes: 100_000_000,
      swapTotalBytes: 0,
      swapUsedBytes: 0,
    },
    uptimeSeconds: 1000,
    processCount: 120,
    filesystems: [
      {
        mount: '/',
        fsType: 'ext4',
        device: '/dev/sda1',
        totalBytes: 100_000_000_000,
        usedBytes: 40_000_000_000,
        availableBytes: 60_000_000_000,
        readOnly: false,
      },
    ],
    disks: [],
    network: [],
    temperatures: [],
    ...overrides,
  }
}

const PROCESS_DEFINITIONS = [
  ['postgres', 1001, 4, 0.12],
  ['jellyfin', 1002, 9, 0.18],
  ['docker-proxy', 1003, 1, 0.03],
  ['monitoring-agent', 1004, 1.5, 0.02],
  ['traefik', 1005, 2, 0.04],
  ['node-exporter', 1006, 0.6, 0.01],
] as const

export function processSamples(at: number, index: number, memoryTotal: number): ProcessSample[] {
  const startedAt = Math.floor(at / 86_400_000) * 86_400_000 - 3_600_000
  return PROCESS_DEFINITIONS.map(([command, pid, baseCpu, memoryShare], offset) => {
    const cpuPct = Math.max(0, baseCpu + Math.sin((index + offset * 11) / 7) * 2)
    const memoryBytes = Math.round(memoryTotal * memoryShare)
    return {
      pid,
      startedAt,
      name: command,
      command,
      state: 'S',
      threads: command === 'postgres' ? 8 : 3,
      cpuPct: Math.round(cpuPct * 100) / 100,
      cpuLazyPct: Math.round(cpuPct * 0.85 * 100) / 100,
      memoryBytes,
      memoryPct: Math.round(memoryShare * 100 * 100) / 100,
    }
  })
}

const SERVICE_DEFINITIONS = [
  ['caddy.service', 'Caddy web server', 'active', 'running'],
  ['postgresql.service', 'PostgreSQL database server', 'active', 'running'],
  ['monitoring-agent.service', 'Monitoring agent', 'active', 'running'],
  ['docker.service', 'Docker Application Container Engine', 'active', 'running'],
  ['backup.timer', 'Nightly backup timer', 'active', 'waiting'],
] as const

export function serviceSamples(at: number, unhealthy = false): Service[] {
  return SERVICE_DEFINITIONS.map(([name, description, activeState, subState], index) => {
    const failed = unhealthy && index === 4
    return {
      name,
      description,
      loadState: 'loaded',
      activeState: failed ? 'failed' : activeState,
      subState: failed ? 'failed' : subState,
      unitFileState: 'enabled',
      failed,
      lastChangedAt: at - (index + 1) * 3_600_000,
    }
  })
}

const CONTAINER_DEFINITIONS = [
  ['caddy', 'caddy:2-alpine', 'running', 'Up 12 days', 'healthy', 0.4, 0.03],
  ['grafana', 'grafana/grafana:11.2', 'running', 'Up 6 days', 'healthy', 1.2, 0.09],
  ['uptime-kuma', 'louislam/uptime-kuma:1', 'running', 'Up 3 days', 'healthy', 0.8, 0.05],
  ['watchtower', 'containrrr/watchtower:latest', 'running', 'Up 3 days', null, 0.1, 0.01],
] as const

export function containerSamples(at: number, memoryTotal: number, unhealthy = false): Container[] {
  return CONTAINER_DEFINITIONS.map(([name, image, state, status, health, cpu, share], index) => ({
    id: `sim-${name}`,
    name,
    image,
    state,
    status,
    // Keep one unhealthy container in the fleet so the incident view is useful.
    health: unhealthy && index === 2 ? 'unhealthy' : health,
    restartCount: index === 3 ? 2 : 0,
    cpuPct: cpu,
    memoryBytes: Math.round(memoryTotal * share),
    memoryLimitBytes: Math.round(memoryTotal * 0.25),
    networkRxBytes: 1_000_000 * (index + 1),
    networkTxBytes: 400_000 * (index + 1),
    blockReadBytes: 2_000_000 * (index + 1),
    blockWriteBytes: 900_000 * (index + 1),
    createdAt: at - 30 * 86_400_000,
    startedAt: at - (index + 2) * 86_400_000,
  }))
}

export interface DemoInventoryInput {
  hostname: string
  arch: string
  cores: number
  memoryBytes: number
  storageBytes: number
  cpuModel: string
}

export function inventoryFor(input: DemoInventoryInput, at: number): Inventory {
  return {
    collectedAt: at,
    hardware: {
      cpuModel: input.cpuModel,
      physicalCores: input.cores,
      logicalCores: input.cores,
      totalMemoryBytes: input.memoryBytes,
      memoryModules: [
        {
          sizeBytes: Math.round(input.memoryBytes / 2),
          type: 'DDR4',
          speedMhz: 3200,
          locator: 'DIMM A1',
        },
      ],
      storageDevices: [
        {
          name: 'sda',
          model: 'Demo SSD',
          sizeBytes: input.storageBytes,
          rotational: false,
          smartHealthy: true,
        },
      ],
      gpus: [],
    },
    system: {
      hostname: input.hostname,
      distribution: 'Debian GNU/Linux',
      distributionVersion: '12 (bookworm)',
      kernel: '6.1.0-demo',
      arch: input.arch,
      bootTime: at - 12 * 86_400_000,
      timezone: 'UTC',
      processCount: 180,
    },
  }
}
