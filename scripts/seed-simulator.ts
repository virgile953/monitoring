#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import type { ProcessSample } from '@monitoring/protocol'
import { eq } from 'drizzle-orm'
import { createConfig } from '../apps/server/src/config.ts'
import { createServices } from '../apps/server/src/context.ts'
import { initDatabase } from '../apps/server/src/database.ts'
import { createLogger } from '../apps/server/src/logger.ts'
import { machines } from '../packages/database/src/schema.ts'
import { snapshot } from '../tests/helpers.ts'

const config = createConfig()
if (config.env === 'production') {
  console.error('Refusing to seed simulated machines in production.')
  process.exit(1)
}
if (!config.simulatorEnabled) {
  console.error('Set SIMULATOR_ENABLED=true to explicitly seed simulated machines.')
  process.exit(1)
}

const logger = createLogger(config.logLevel)
const runtime = initDatabase(config, logger)
const services = createServices({ config, db: runtime.db, sqlite: runtime.sqlite, logger })
const existing = runtime.db
  .select({ id: machines.id })
  .from(machines)
  .where(eq(machines.simulated, true))
  .all()
if (existing.length > 0) {
  console.log(`Simulator already seeded: ${existing.length} machines.`)
  services.aggregation.stop()
  runtime.close()
  process.exit(0)
}

const definitions = [
  {
    name: 'SIM-OVH-Production',
    host: 'sim-ovh-prod',
    provider: 'OVH',
    category: 'production-server',
    policy: 'always-online',
    cores: 8,
    memory: 16 * 1024 ** 3,
    storage: 160 * 1024 ** 3,
    baseCpu: 25,
    capabilities: ['commands', 'latency', 'speedtest', 'speedtest-fallback'],
    offline: false,
  },
  {
    name: 'SIM-OCI-Free',
    host: 'sim-oci-free',
    provider: 'Oracle Cloud',
    category: 'cloud-vps',
    policy: 'always-online',
    cores: 4,
    memory: 24 * 1024 ** 3,
    storage: 200 * 1024 ** 3,
    baseCpu: 12,
    capabilities: ['commands', 'latency', 'speedtest', 'speedtest-fallback'],
    offline: false,
  },
  {
    name: 'SIM-Homelab',
    host: 'sim-homelab',
    provider: 'Homelab',
    category: 'homelab',
    policy: 'on-demand',
    cores: 12,
    memory: 32 * 1024 ** 3,
    storage: 8 * 1024 ** 4,
    baseCpu: 35,
    capabilities: ['commands', 'latency', 'speedtest', 'speedtest-fallback'],
    offline: false,
  },
  {
    name: 'SIM-Workstation',
    host: 'sim-workstation',
    provider: 'Desktop',
    category: 'development-workstation',
    policy: 'on-demand',
    cores: 8,
    memory: 32 * 1024 ** 3,
    storage: 2 * 1024 ** 4,
    baseCpu: 18,
    // Online but deliberately old: it does not advertise speedtest support.
    capabilities: ['commands', 'latency'],
    offline: false,
  },
  {
    name: 'SIM-Offline-Backup',
    host: 'sim-offline-backup',
    provider: 'Homelab',
    category: 'homelab',
    policy: 'on-demand',
    cores: 4,
    memory: 8 * 1024 ** 3,
    storage: 4 * 1024 ** 4,
    baseCpu: 0,
    capabilities: ['commands', 'latency', 'speedtest', 'speedtest-fallback'],
    offline: true,
  },
] as const

const now = Date.now()
const bootId = randomUUID()
const loopStates: Array<{
  machineId: string
  definition: (typeof definitions)[number]
  sessionId: string
  sequence: number
}> = []
for (const definition of definitions) {
  const enrolled = services.enrollment.enroll({
    token: services.enrollment.createToken({
      label: 'simulator',
      ttlSeconds: 3600,
      autoApprove: true,
      createdBy: null,
    }).token,
    machineId: randomUUID(),
    hostname: definition.host,
    arch: 'x86_64',
    os: 'Ubuntu',
    osVersion: '24.04',
    kernel: '6.8.0-simulated',
    agentVersion: config.agentLatestVersion,
    protocolVersion: 1,
  })
  runtime.db
    .update(machines)
    .set({
      displayName: definition.name,
      provider: definition.provider,
      category: definition.category,
      availabilityPolicy: definition.policy,
      tags: ['simulated', definition.provider.toLowerCase().replace(/\s+/g, '-')],
      simulated: true,
      cpuCores: definition.cores,
      memoryTotalBytes: definition.memory,
      storageTotalBytes: definition.storage,
      capabilities: [...definition.capabilities],
      ...(definition.offline ? { status: 'offline' } : {}),
    })
    .where(eq(machines.id, enrolled.machineId))
    .run()

  if (definition.offline) {
    console.log(`Seeded ${definition.name} (${enrolled.machineId}) as offline`)
    continue
  }

  const sessionId = randomUUID()
  const points = 24 * 60
  for (let index = 0; index < points; index += 1) {
    const observedAt = now - (points - index) * 60_000
    const wave = Math.sin((index / 60) * Math.PI) * 12
    const cpu = Math.max(1, definition.baseCpu + wave + (index % 7))
    const memory = definition.memory * (0.35 + (index % 60) / 400)
    const rx = 1_500_000 + (index % 120) * 80_000
    services.telemetry.ingest(
      {
        machineId: enrolled.machineId,
        bootId,
        sessionId,
        receivedAt: now,
        currentSessionId: sessionId,
      },
      index + 1,
      observedAt,
      snapshot({
        cpu: {
          ...snapshot().cpu,
          usagePct: cpu,
          userPct: cpu * 0.6,
          systemPct: cpu * 0.3,
          physicalCores: definition.cores,
          logicalCores: definition.cores,
        },
        memory: {
          ...snapshot().memory,
          totalBytes: definition.memory,
          usedBytes: memory,
          availableBytes: definition.memory - memory,
        },
        filesystems: [
          {
            mount: '/',
            fsType: 'ext4',
            device: '/dev/sda1',
            totalBytes: definition.storage,
            usedBytes: definition.storage * (0.42 + (index % 10) / 100),
            availableBytes: definition.storage * (0.58 - (index % 10) / 100),
            readOnly: false,
          },
        ],
        network: [
          {
            interface: 'eth0',
            rxBytes: index * rx,
            txBytes: index * rx * 0.35,
            rxPackets: index * 2000,
            txPackets: index * 800,
            rxErrors: 0,
            txErrors: 0,
            rxDropped: 0,
            txDropped: 0,
            rxBps: rx,
            txBps: rx * 0.35,
            linkUp: true,
            speedMbps: 1000,
            addresses: ['10.0.0.10'],
            classification: 'ethernet',
          },
        ],
      }),
    )
  }
  loopStates.push({ machineId: enrolled.machineId, definition, sessionId, sequence: points + 1 })
  console.log(`Seeded ${definition.name} (${enrolled.machineId})`)
}
console.log(
  `Simulated machines seeded in ${config.databasePath}. They are marked simulated and must never be treated as production inventory.`,
)
services.aggregation.stop()
if (process.env.SIMULATOR_LOOP === 'true') {
  const simulatedProcesses = (at: number, index: number, memoryTotal: number): ProcessSample[] => {
    const startedAt = Math.floor(at / 86_400_000) * 86_400_000 - 3_600_000
    const definitions = [
      ['postgres', 1001, 4, 0.12],
      ['jellyfin', 1002, 9, 0.18],
      ['docker-proxy', 1003, 1, 0.03],
      ['monitoring-agent', 1004, 1.5, 0.02],
      ['traefik', 1005, 2, 0.04],
    ] as const
    return definitions.map(([command, pid, baseCpu, memoryShare], offset) => {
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
  const tick = () => {
    const at = Date.now()
    for (const state of loopStates) {
      const index = state.sequence
      const wave = Math.sin((at / 60_000) * Math.PI) * 12
      const cpu = Math.max(1, state.definition.baseCpu + wave + (index % 7))
      const memory = state.definition.memory * (0.38 + (index % 60) / 400)
      const rx = 1_500_000 + (index % 120) * 80_000
      services.telemetry.ingest(
        {
          machineId: state.machineId,
          bootId,
          sessionId: state.sessionId,
          receivedAt: at,
          currentSessionId: state.sessionId,
        },
        state.sequence++,
        at,
        snapshot({
          cpu: {
            ...snapshot().cpu,
            usagePct: cpu,
            userPct: cpu * 0.6,
            systemPct: cpu * 0.3,
            physicalCores: state.definition.cores,
            logicalCores: state.definition.cores,
          },
          memory: {
            ...snapshot().memory,
            totalBytes: state.definition.memory,
            usedBytes: memory,
            availableBytes: state.definition.memory - memory,
          },
          filesystems: [
            {
              mount: '/',
              fsType: 'ext4',
              device: '/dev/sda1',
              totalBytes: state.definition.storage,
              usedBytes: state.definition.storage * 0.44,
              availableBytes: state.definition.storage * 0.56,
              readOnly: false,
            },
          ],
          network: [
            {
              interface: 'eth0',
              rxBytes: index * rx,
              txBytes: index * rx * 0.35,
              rxPackets: index * 2000,
              txPackets: index * 800,
              rxErrors: 0,
              txErrors: 0,
              rxDropped: 0,
              txDropped: 0,
              rxBps: rx,
              txBps: rx * 0.35,
              linkUp: true,
              speedMbps: 1000,
              addresses: ['10.0.0.10'],
              classification: 'ethernet',
            },
          ],
        }),
      )
      services.telemetry.recordProcesses(
        state.machineId,
        at,
        at,
        180 + (index % 20),
        simulatedProcesses(at, index, state.definition.memory),
      )
    }
  }
  tick()
  setInterval(tick, 5_000)
  console.log('Simulator loop active (5s telemetry).')
} else {
  runtime.close()
}
