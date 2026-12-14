import { describe, expect, test } from 'bun:test'
import {
  AgentMessageSchema,
  CollectorConfigSchema,
  ServerToAgentMessageSchema,
} from '../packages/protocol/src/index.ts'

const baseTelemetry = {
  cpu: {
    usagePct: 1,
    userPct: 1,
    systemPct: 0,
    idlePct: 99,
    iowaitPct: 0,
    stealPct: 0,
    perCorePct: [],
    load1: null,
    load5: null,
    load15: null,
    frequencyMhz: null,
    temperatureMaxC: null,
    physicalCores: null,
    logicalCores: 1,
  },
  memory: {
    totalBytes: 1,
    usedBytes: 0,
    availableBytes: 1,
    cachedBytes: null,
    buffersBytes: null,
    swapTotalBytes: 0,
    swapUsedBytes: 0,
  },
  uptimeSeconds: 0,
  processCount: null,
  filesystems: [],
  disks: [],
  network: [],
  temperatures: [],
  gpus: [],
}

describe('protocol optional and null semantics', () => {
  test('legacy announcements without capabilities are accepted', () => {
    const result = AgentMessageSchema.safeParse({
      type: 'announce',
      seq: 1,
      protocolVersion: 1,
      agentVersion: '0.5.0',
      machineId: 'machine-0001',
      bootId: 'boot-0001',
      sessionId: 'session-0001',
      hostname: 'legacy',
      startedAt: 0,
      os: {
        distribution: 'Debian',
        distributionVersion: '12',
        kernel: '6.1',
        arch: 'amd64',
      },
      hardwareSummary: {
        cpuModel: null,
        physicalCores: null,
        logicalCores: null,
        totalMemoryBytes: null,
      },
      collectors: [],
      interfaces: [],
    })
    expect(result.success).toBe(true)
    if (result.success) expect(result.data.capabilities).toBeUndefined()
  })

  test('unknown optional properties are stripped, not rejected', () => {
    const config = CollectorConfigSchema.parse({
      intervals: { cpu: 5000 },
      futureSetting: true,
    }) as Record<string, unknown>
    expect(config.intervals).toEqual({ cpu: 5000 })
    expect(config.futureSetting).toBeUndefined()
  })

  test('explicit empty collections and false survive parsing', () => {
    const config = CollectorConfigSchema.parse({
      enabledCollectors: [],
      monitoredServices: [],
      accountingInterfaces: [],
      dockerEnabled: false,
      updatesEnabled: false,
    })
    expect(config.enabledCollectors).toEqual([])
    expect(config.monitoredServices).toEqual([])
    expect(config.accountingInterfaces).toEqual([])
    expect(config.dockerEnabled).toBe(false)
    expect(config.updatesEnabled).toBe(false)
  })

  test('missing optional config fields stay absent', () => {
    const config = CollectorConfigSchema.parse({})
    expect(Object.keys(config)).toEqual([])
  })

  test('nullable heartbeat uptime accepts null and zero', () => {
    for (const uptimeSeconds of [null, 0]) {
      const message = {
        type: 'heartbeat',
        seq: 1,
        bootId: 'boot',
        sessionId: 'session-0001',
        sentAt: 0,
        uptimeSeconds,
      }
      expect(AgentMessageSchema.safeParse(message).success).toBe(true)
    }
  })

  test('missing required nullable heartbeat uptime is rejected', () => {
    const result = AgentMessageSchema.safeParse({
      type: 'heartbeat',
      seq: 1,
      bootId: 'boot',
      sessionId: 'session-0001',
      sentAt: 0,
    })
    expect(result.success).toBe(false)
  })

  test('empty telemetry collections and zero counters are valid', () => {
    const result = AgentMessageSchema.safeParse({
      type: 'telemetry',
      seq: 1,
      bootId: 'boot',
      sessionId: 'session-0001',
      observedAt: 0,
      snapshot: baseTelemetry,
    })
    expect(result.success).toBe(true)
  })

  test('large safe cumulative counters survive validation', () => {
    const snapshot = structuredClone(baseTelemetry)
    snapshot.network = [
      {
        interface: 'eth0',
        rxBytes: Number.MAX_SAFE_INTEGER,
        txBytes: Number.MAX_SAFE_INTEGER,
        rxPackets: 0,
        txPackets: 0,
        rxErrors: 0,
        txErrors: 0,
        rxDropped: 0,
        txDropped: 0,
        rxBps: 0,
        txBps: 0,
        linkUp: true,
        speedMbps: null,
        addresses: [],
        classification: 'unknown',
      },
    ]
    expect(
      AgentMessageSchema.safeParse({
        type: 'telemetry',
        seq: 1,
        bootId: 'boot',
        sessionId: 'session-0001',
        observedAt: 0,
        snapshot,
      }).success,
    ).toBe(true)
  })

  test('unsupported message types are rejected', () => {
    expect(ServerToAgentMessageSchema.safeParse({ type: 'server_extension' }).success).toBe(false)
    expect(AgentMessageSchema.safeParse({ type: 'agent_extension' }).success).toBe(false)
  })

  test('unsupported protocol versions and invalid enums are rejected', () => {
    const base = {
      type: 'latency_plan',
      revision: 'rev',
      targets: [
        {
          targetMachineId: 'machine-0002',
          transport: 'tailscale',
          method: 'icmp',
          address: '100.64.0.2',
          port: null,
          intervalSeconds: 60,
          offsetSeconds: 0,
        },
      ],
    }
    expect(ServerToAgentMessageSchema.safeParse(base).success).toBe(true)
    expect(
      ServerToAgentMessageSchema.safeParse({
        ...base,
        targets: [{ ...base.targets[0], transport: 'carrier-pigeon' }],
      }).success,
    ).toBe(false)
    expect(
      AgentMessageSchema.safeParse({
        type: 'announce',
        seq: 1,
        protocolVersion: 0,
        agentVersion: '0.5.0',
        machineId: 'machine-0001',
        bootId: 'boot',
        sessionId: 'session-0001',
        hostname: 'legacy',
        startedAt: 0,
        os: {
          distribution: 'Debian',
          distributionVersion: '12',
          kernel: '6.1',
          arch: 'amd64',
        },
        hardwareSummary: {
          cpuModel: null,
          physicalCores: null,
          logicalCores: null,
          totalMemoryBytes: null,
        },
        collectors: [],
        interfaces: [],
      }).success,
    ).toBe(false)
  })

  test('invalid measurement values are rejected', () => {
    const report = {
      type: 'latency_report',
      bootId: 'boot',
      sessionId: 'session-0001',
      batchId: 'batch-0001',
      observedAt: 0,
      measurements: [
        {
          targetMachineId: 'machine-0002',
          transport: 'tailscale',
          method: 'icmp',
          address: '100.64.0.2',
          observedAt: 0,
          minRttMs: -1,
          avgRttMs: 1,
          maxRttMs: 1,
          jitterMs: 0,
          packetLossPct: 0,
          probeCount: 1,
          successCount: 1,
          reachable: true,
          directConnection: null,
          relayed: null,
          error: null,
        },
      ],
    }
    expect(AgentMessageSchema.safeParse(report).success).toBe(false)
  })

  test('latency target port is nullable but not optional', () => {
    const target = {
      targetMachineId: 'machine-0002',
      transport: 'tailscale',
      method: 'icmp',
      address: '100.64.0.2',
      port: null,
      intervalSeconds: 60,
      offsetSeconds: 0,
    }
    expect(
      ServerToAgentMessageSchema.safeParse({
        type: 'latency_plan',
        revision: 'rev',
        targets: [target],
      }).success,
    ).toBe(true)
    const { port: _port, ...withoutPort } = target
    expect(
      ServerToAgentMessageSchema.safeParse({
        type: 'latency_plan',
        revision: 'rev',
        targets: [withoutPort],
      }).success,
    ).toBe(false)
  })
})
