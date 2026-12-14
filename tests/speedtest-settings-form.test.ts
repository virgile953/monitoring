import { describe, expect, test } from 'bun:test'
import {
  emptyServer,
  toServerInput,
  validateSettings,
} from '../apps/web/src/features/speedtests/settings-form.ts'
import { DEFAULT_SPEEDTEST_SETTINGS } from '../packages/protocol/src/index.ts'
import { BUILTIN_SPEEDTEST_SERVERS } from '../packages/protocol/src/speedtest.ts'

const settings = { ...DEFAULT_SPEEDTEST_SETTINGS }
const servers = [{ id: 'paris-1' }, { id: 'lyon-1' }]

describe('speedtest settings form', () => {
  test('accepts the default configuration', () => {
    expect(validateSettings(settings, servers)).toBeNull()
  })

  test('rejects inconsistent overrides with actionable messages', () => {
    expect(
      validateSettings({ ...settings, transport: 'udp', maxAggregateBitrateMbps: null }, servers),
    ).toContain('UDP requires')
    expect(
      validateSettings(
        {
          ...settings,
          provider: 'external-iperf3',
          serverSelection: 'manual',
          preferredServerId: null,
        },
        servers,
      ),
    ).toContain('Manual server selection')
    expect(validateSettings({ ...settings, preferredServerId: 'gone' }, servers)).toContain(
      'no longer exists',
    )
    expect(
      validateSettings(
        { ...settings, downloadDurationSeconds: settings.maxDurationSeconds + 1 },
        servers,
      ),
    ).toContain('Download duration')
    expect(validateSettings({ ...settings, streams: settings.maxStreams + 1 }, servers)).toContain(
      'Streams cannot exceed',
    )
    expect(
      validateSettings(
        {
          ...settings,
          retry: { ...settings.retry, maxRetryDelayMs: settings.retry.minRetryDelayMs - 1 },
        },
        servers,
      ),
    ).toContain('maximum retry delay')
    expect(
      validateSettings(
        { ...settings, highBandwidthThresholdBytes: settings.maxEstimatedTrafficBytes + 1 },
        servers,
      ),
    ).toContain('confirmation threshold')
  })

  test('round-trips a registry server through the edit form', () => {
    const server = BUILTIN_SPEEDTEST_SERVERS[0]!
    const input = toServerInput(server)
    expect(input.id).toBe(server.id)
    expect(input.portExpression).toBe(server.portExpression)
    expect(input).not.toHaveProperty('ports')
    expect(input).not.toHaveProperty('builtin')
  })

  test('creates a disabled-by-default-priority new server', () => {
    const server = emptyServer([{ priority: 10 }, { priority: 40 }])
    expect(server.priority).toBe(50)
    expect(server.enabled).toBe(true)
    expect(server.portExpression).toBe('5200-5209')
    expect(emptyServer([]).priority).toBe(10)
  })
})
