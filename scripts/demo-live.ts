#!/usr/bin/env bun
/**
 * Bounded live telemetry for the isolated demonstration database.
 * Only machines marked simulated and online are touched.
 */
import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { createConfig } from '../apps/server/src/config.ts'
import { createServices } from '../apps/server/src/context.ts'
import { initDatabase } from '../apps/server/src/database.ts'
import { createLogger } from '../apps/server/src/logger.ts'
import { machines } from '../packages/database/src/schema.ts'
import { containerSamples, processSamples, serviceSamples, snapshot } from './demo-fixtures.ts'

if (!createConfig().simulatorEnabled) {
  console.error('demo-live refuses to run without SIMULATOR_ENABLED=true')
  process.exit(1)
}

const config = createConfig()
const logger = createLogger(config.logLevel)
const runtime = initDatabase(config, logger)
const services = createServices({ config, db: runtime.db, sqlite: runtime.sqlite, logger })
const simulated = runtime.db
  .select()
  .from(machines)
  .where(and(eq(machines.simulated, true), eq(machines.status, 'online')))
  .all()

if (simulated.length === 0) {
  console.log('demo-live: no online simulated machines to update')
  services.aggregation.stop()
  runtime.close()
  process.exit(0)
}

const sessionId = randomUUID()
const bootId = randomUUID()
const sequence = new Map<string, number>(simulated.map((machine) => [machine.id, 1500]))
let stopping = false
let ticks = 0

function tick(): void {
  const at = Date.now()
  ticks += 1
  for (const machine of simulated) {
    const index = sequence.get(machine.id) ?? 1
    sequence.set(machine.id, index + 1)
    const cores = machine.cpuCores ?? 4
    const memoryTotal = machine.memoryTotalBytes ?? 8 * 1024 ** 3
    const storage = machine.storageTotalBytes ?? 100 * 1024 ** 3
    const wave = Math.sin((at / 60_000) * Math.PI) * 8
    const cpu = Math.max(1, Math.min(98, 18 + cores * 2 + wave + (index % 7)))
    const memory = memoryTotal * (0.36 + (index % 60) / 500)
    const rx = 1_200_000 + (index % 120) * 60_000
    services.telemetry.ingest(
      {
        machineId: machine.id,
        bootId,
        sessionId,
        receivedAt: at,
        currentSessionId: sessionId,
      },
      index,
      at,
      snapshot({
        cpu: {
          ...snapshot().cpu,
          usagePct: cpu,
          userPct: cpu * 0.6,
          systemPct: cpu * 0.3,
          physicalCores: cores,
          logicalCores: cores,
        },
        memory: {
          ...snapshot().memory,
          totalBytes: memoryTotal,
          usedBytes: memory,
          availableBytes: memoryTotal - memory,
        },
        filesystems: [
          {
            mount: '/',
            fsType: 'ext4',
            device: '/dev/vda1',
            totalBytes: storage,
            usedBytes: storage * 0.44,
            availableBytes: storage * 0.56,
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
            addresses: ['192.0.2.10'],
            classification: 'ethernet',
          },
        ],
      }),
    )
    services.telemetry.recordProcesses(
      machine.id,
      at,
      at,
      180 + (index % 20),
      processSamples(at, index, memoryTotal),
    )
    if (ticks === 1 || ticks % 6 === 0) {
      const unhealthy = machine.displayName?.includes('Homelab') ?? false
      services.telemetry.recordServices(machine.id, serviceSamples(at, unhealthy))
      services.telemetry.recordContainers(machine.id, containerSamples(at, memoryTotal, unhealthy))
    }
  }
}

tick()
const timer = setInterval(tick, 5_000)
console.log(`demo-live: updating ${simulated.length} simulated machines every 5s`)

function stop(): void {
  if (stopping) return
  stopping = true
  clearInterval(timer)
  services.aggregation.stop()
  runtime.close()
  process.exit(0)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
