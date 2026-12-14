#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { createConfig } from '../apps/server/src/config.ts'
import { createServices } from '../apps/server/src/context.ts'
import { initDatabase } from '../apps/server/src/database.ts'
import { createLogger } from '../apps/server/src/logger.ts'
import {
  agentConfigurationMachines,
  availabilityEvents,
  incidents,
  machines,
  speedTests,
} from '../packages/database/src/schema.ts'
import {
  containerSamples,
  inventoryFor,
  processSamples,
  serviceSamples,
  snapshot,
} from './demo-fixtures.ts'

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
    capabilities: [
      'commands',
      'latency',
      'speedtest',
      'speedtest-fallback',
      'monitoring_config.v1',
    ],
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
    capabilities: [
      'commands',
      'latency',
      'speedtest',
      'speedtest-fallback',
      'monitoring_config.v1',
    ],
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
    capabilities: [
      'commands',
      'latency',
      'speedtest',
      'speedtest-fallback',
      'monitoring_config.v1',
    ],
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
    capabilities: ['commands', 'latency', 'monitoring_config.v1'],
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
    capabilities: [
      'commands',
      'latency',
      'speedtest',
      'speedtest-fallback',
      'monitoring_config.v1',
    ],
    offline: true,
  },
  {
    name: 'SIM-Legacy-Agent',
    host: 'sim-legacy-agent',
    provider: 'Legacy',
    category: 'other',
    policy: 'on-demand',
    cores: 2,
    memory: 4 * 1024 ** 3,
    storage: 30 * 1024 ** 3,
    baseCpu: 8,
    // Online legacy agent: it does not advertise centralized configuration support.
    capabilities: ['commands', 'latency'],
    offline: false,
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
const seededMachineIds = new Map<string, string>()
for (const definition of definitions) {
  const enrolled = services.enrollment.enrollSimulated({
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
  seededMachineIds.set(definition.host, enrolled.machineId)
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

  const inventory = inventoryFor(
    {
      hostname: definition.host,
      arch: 'x86_64',
      cores: definition.cores,
      memoryBytes: definition.memory,
      storageBytes: definition.storage,
      cpuModel: 'Demo CPU',
    },
    now,
  )
  services.telemetry.recordInventory(
    enrolled.machineId,
    now,
    inventory as unknown as {
      hardware: Record<string, unknown>
      system: Record<string, unknown>
    },
    null,
  )
  const unhealthy = definition.host === 'sim-homelab'
  services.telemetry.recordServices(enrolled.machineId, serviceSamples(now, unhealthy))
  services.telemetry.recordContainers(
    enrolled.machineId,
    containerSamples(now, definition.memory, unhealthy),
  )
  services.telemetry.recordProcesses(
    enrolled.machineId,
    now,
    now,
    180,
    processSamples(now, points, definition.memory),
  )
  if (definition.capabilities.includes('speedtest')) {
    const rows = [
      { server: 'Scaleway Vitry', provider: 'Scaleway', download: 912.4, upload: 847.1, age: 1 },
      { server: 'Scaleway Vitry', provider: 'Scaleway', download: 884.9, upload: 811.6, age: 4 },
      { server: 'OVH Gravelines', provider: 'OVH', download: 621.2, upload: 588.4, age: 9 },
      { server: 'Scaleway Vitry', provider: 'Scaleway', download: 903.7, upload: 839.2, age: 15 },
    ]
    for (const row of rows) {
      const finishedAt = now - row.age * 86_400_000
      const id = randomUUID()
      runtime.db
        .insert(speedTests)
        .values({
          id,
          machineId: enrolled.machineId,
          commandId: id,
          status: 'completed',
          phase: 'complete',
          target: `${row.server} · speedtest.example.net:5201`,
          targetKind: 'external-iperf3',
          provider: row.provider,
          serverId: row.server.toLowerCase().replace(/\s+/g, '-'),
          serverName: row.server,
          targetHost: 'speedtest.example.net',
          targetPort: 5201,
          transport: 'tcp',
          durationSeconds: 10,
          latencyMs: 8 + row.age,
          jitterMs: 0.4,
          downloadMbps: row.download,
          uploadMbps: row.upload,
          requestedBy: 'demo',
          bytesTransferred: Math.round(row.download * 1_000_000),
          estimatedTrafficBytes: 96_000_000,
          createdAt: finishedAt - 30_000,
          startedAt: finishedAt - 25_000,
          finishedAt,
          expiresAt: finishedAt,
          updatedAt: finishedAt,
        })
        .run()
    }
  }
  console.log(`Seeded ${definition.name} (${enrolled.machineId})`)
}

// A small amount of history for the views that do not depend on live telemetry.
const homelab = loopStates.find((state) => state.definition.host === 'sim-homelab')
const workstation = loopStates.find((state) => state.definition.host === 'sim-workstation')
if (homelab) {
  runtime.db
    .insert(incidents)
    .values({
      id: randomUUID(),
      machineId: homelab.machineId,
      kind: 'filesystem-low',
      severity: 'warning',
      status: 'open',
      title: 'Filesystem capacity low on /srv/media',
      message: 'The /srv/media filesystem is 91% used.',
      conditionKey: 'filesystem:/srv/media',
      dedupeKey: 'demo-filesystem-low',
      startedAt: now - 4 * 3_600_000,
      createdAt: now - 4 * 3_600_000,
      updatedAt: now - 4 * 3_600_000,
      context: { mount: '/srv/media', usedPct: 91 },
    })
    .run()
}
if (workstation) {
  runtime.db
    .insert(incidents)
    .values({
      id: randomUUID(),
      machineId: workstation.machineId,
      kind: 'cpu-high',
      severity: 'info',
      status: 'resolved',
      title: 'Sustained high CPU',
      message: 'CPU usage stayed above 90% for five minutes.',
      conditionKey: 'cpu',
      dedupeKey: 'demo-cpu-high-resolved',
      startedAt: now - 26 * 3_600_000,
      resolvedAt: now - 25 * 3_600_000,
      createdAt: now - 26 * 3_600_000,
      updatedAt: now - 25 * 3_600_000,
      context: { usagePct: 94 },
    })
    .run()
}
const offline = runtime.db
  .select({ id: machines.id })
  .from(machines)
  .where(eq(machines.simulated, true))
  .all()
for (const machine of offline) {
  if (loopStates.some((state) => state.machineId === machine.id)) continue
  runtime.db
    .insert(availabilityEvents)
    .values({
      machineId: machine.id,
      type: 'status',
      fromStatus: 'online',
      toStatus: 'offline',
      at: now - 2 * 86_400_000,
      details: { reason: 'simulated network outage' },
    })
    .run()
}
// Demo configuration scenarios use the same server-authoritative workflow
// as the dashboard. Demonstration mode's simulated delivery adapter makes
// safe local acknowledgements; no real agent or external machine is touched.
const configActor = { type: 'system' as const, id: 'simulator' }
const standardProfile = services.agentConfiguration.createProfile(
  {
    name: 'Demo standard fleet',
    description: 'Shared baseline for VPS and homelab agents',
    settings: {
      enabledCollectors: [
        'cpu',
        'memory',
        'network',
        'diskio',
        'filesystem',
        'systemd',
        'temperature',
        'processes',
        'hardware',
        'updates',
        'tailscale',
      ],
      intervals: {
        cpu: 10000,
        memory: 10000,
        network: 10000,
        diskio: 10000,
        filesystem: 30000,
        systemd: 30000,
        temperature: 15000,
        processes: 15000,
        hardware: 86400000,
        updates: 21600000,
        tailscale: 60000,
        heartbeat: 10000,
      },
    },
  },
  configActor,
)
type DemoProposal = Parameters<typeof services.agentConfiguration.previewMachine>[1]
const applyDemoConfig = (machineId: string, proposal: DemoProposal, reason: string) => {
  const current = services.agentConfiguration.getMachineConfiguration(machineId)
  const preview = services.agentConfiguration.previewMachine(machineId, proposal)
  return services.agentConfiguration.updateMachineConfiguration(
    machineId,
    {
      ...proposal,
      expectedVersion: current.version,
      previewFingerprint: preview.fingerprint,
      reason,
    },
    configActor,
  )
}
const ovhId = seededMachineIds.get('sim-ovh-prod')
const ociId = seededMachineIds.get('sim-oci-free')
const homelabId = seededMachineIds.get('sim-homelab')
const offlineId = seededMachineIds.get('sim-offline-backup')
if (ovhId && ociId && homelabId && offlineId) {
  const centralize = (machineId: string) =>
    applyDemoConfig(
      machineId,
      { mode: 'managed', profileId: standardProfile.id },
      'Demo centralization with shared profile',
    )
  centralize(ovhId)
  centralize(ociId)
  applyDemoConfig(
    ociId,
    { overrides: { intervals: { cpu: 15000 } }, resetOverrides: [] },
    'Demo per-machine interval override',
  )
  centralize(homelabId)
  const beforeRejected = services.agentConfiguration.getMachineConfiguration(homelabId)
  applyDemoConfig(
    homelabId,
    { overrides: { intervals: { cpu: 20000 } }, resetOverrides: [] },
    'Demo revision rejected by simulated agent',
  )
  const afterRejected = services.agentConfiguration.getMachineConfiguration(homelabId)
  runtime.db
    .update(agentConfigurationMachines)
    .set({
      deliveryStatus: 'rejected',
      appliedRevision: beforeRejected.appliedRevision,
      appliedDigest: beforeRejected.appliedDigest,
      appliedConfig: beforeRejected.appliedConfig as never,
      appliedAt: beforeRejected.appliedAt,
      appliedStatus: beforeRejected.appliedStatus,
      appliedReasonCode: beforeRejected.appliedReasonCode,
      appliedLimitations: beforeRejected.appliedLimitations,
      lastFailureCode: 'invalid_interval',
      lastFailureRevision: afterRejected.desiredRevision,
      lastFailureAt: Date.now(),
      retryCount: 0,
      nextRetryAt: null,
    })
    .where(eq(agentConfigurationMachines.machineId, homelabId))
    .run()
  centralize(offlineId)
  console.log(
    'Seeded demo configuration scenarios: shared profile, override, offline pending delivery, rejected revision, local machine and unsupported legacy agent.',
  )
}

console.log(
  `Simulated machines seeded in ${config.databasePath}. They are marked simulated and must never be treated as production inventory.`,
)
services.aggregation.stop()
if (process.env.SIMULATOR_LOOP === 'true') {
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
        processSamples(at, index, state.definition.memory),
      )
    }
  }
  tick()
  setInterval(tick, 5_000)
  console.log('Simulator loop active (5s telemetry).')
} else {
  runtime.close()
}
