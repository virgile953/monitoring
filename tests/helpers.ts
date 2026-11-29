import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { TelemetrySnapshot } from '@monitoring/protocol'
import { createConfig } from '../apps/server/src/config.ts'
import { createServices, type ServiceContainer } from '../apps/server/src/context.ts'
import type { DatabaseRuntime } from '../apps/server/src/database.ts'
import { initDatabase } from '../apps/server/src/database.ts'
import { createLogger } from '../apps/server/src/logger.ts'

export interface TestContext {
  dir: string
  runtime: DatabaseRuntime
  services: ServiceContainer
  close: () => void
}

export function createTestContext(): TestContext {
  const dir = mkdtempSync(path.join(tmpdir(), 'monitoring-test-'))
  const config = createConfig({
    env: 'test',
    isProduction: false,
    databasePath: path.join(dir, 'monitoring.sqlite'),
    dataDir: dir,
    backupsDir: path.join(dir, 'backups'),
    artifactsDir: path.join(dir, 'artifacts'),
    staticDir: path.join(dir, 'public'),
    authSecret: 'test-secret-value-at-least-32-characters-long',
    machineTokenPepper: 'test-machine-token-pepper-value',
    encryptionKey: 'test-encryption-key-value-32-bytes!!',
    logLevel: 'error',
  })
  const logger = createLogger('error')
  const runtime = initDatabase(config, logger)
  const services = createServices({ config, db: runtime.db, sqlite: runtime.sqlite, logger })
  return {
    dir,
    runtime,
    services,
    close: () => {
      runtime.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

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

export function enrollMachine(context: TestContext, autoApprove = true) {
  const token = context.services.enrollment.createToken({
    label: 'test',
    ttlSeconds: 3600,
    autoApprove,
    createdBy: null,
  })
  return context.services.enrollment.enroll({
    token: token.token,
    machineId: crypto.randomUUID(),
    hostname: 'test-host',
    arch: 'x86_64',
    os: 'Ubuntu',
    osVersion: '24.04',
    kernel: '6.8.0',
    agentVersion: '0.1.0',
    protocolVersion: 1,
  })
}
