import { afterEach, describe, expect, test } from 'bun:test'
import { createConfig } from '../apps/server/src/config.ts'
import {
  AGENT_MESSAGE_MAX_BYTES,
  DASHBOARD_MESSAGE_MAX_BYTES,
  TelemetryBatchMessageSchema,
} from '../packages/protocol/src/index.ts'

const saved: Record<string, string | undefined> = {}
function withEnv(name: string, value: string): void {
  if (!(name in saved)) saved[name] = process.env[name]
  process.env[name] = value
}

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
    delete saved[name]
  }
})

function testConfig() {
  return createConfig({
    env: 'test',
    isProduction: false,
    appUrl: 'http://127.0.0.1:3000',
    agentPublicUrl: 'ws://127.0.0.1:3001',
  })
}

describe('bounded resource configuration', () => {
  test('protocol message limits remain explicit', () => {
    expect(AGENT_MESSAGE_MAX_BYTES).toBe(512 * 1024)
    expect(DASHBOARD_MESSAGE_MAX_BYTES).toBe(64 * 1024)
    const batch = TelemetryBatchMessageSchema.safeParse({
      type: 'telemetry_batch',
      bootId: 'boot-1',
      sessionId: 'session-1',
      items: [],
    })
    expect(batch.success).toBe(false)
  })

  test('speedtest and latency bounds clamp extreme configuration values', () => {
    withEnv('SPEEDTEST_MAX_DOWNLOAD_BYTES', '1')
    withEnv('SPEEDTEST_MAX_UPLOAD_BYTES', '9999999999')
    withEnv('SPEEDTEST_TIMEOUT_MS', '1000')
    withEnv('LATENCY_INTERVAL_SECONDS', '1')
    const low = testConfig()
    expect(low.speedtestMaxDownloadBytes).toBe(1024 * 1024)
    expect(low.speedtestMaxUploadBytes).toBe(64 * 1024 * 1024)
    expect(low.speedtestTimeoutMs).toBe(10_000)
    expect(low.latencyIntervalSeconds).toBe(30)
  })

  test('latency intervals clamp at the upper bound', () => {
    withEnv('LATENCY_INTERVAL_SECONDS', '999999')
    expect(testConfig().latencyIntervalSeconds).toBe(3600)
  })

  test('invalid ports produce actionable configuration errors', () => {
    expect(() =>
      createConfig({
        env: 'test',
        isProduction: false,
        appUrl: 'http://127.0.0.1:3000',
        agentPublicUrl: 'ws://127.0.0.1:3001',
        appPort: 70_000,
      }),
    ).toThrow(/APP_PORT/)
  })
})
