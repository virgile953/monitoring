import { describe, expect, test } from 'bun:test'
import { validateSpeedtestStart } from '../apps/web/src/features/speedtests/start-validation.ts'

const parsed = (valid = true, error: string | null = null) => ({
  original: '',
  valid,
  ports: valid ? [5200] : [],
  normalized: valid ? '5200' : '',
  count: valid ? 1 : 0,
  error,
})

const preview = (overrides: Record<string, unknown> = {}) =>
  ({
    canStart: true,
    reason: null,
    settings: { maxDurationSeconds: 30, maxStreams: 8 },
    ...overrides,
  }) as never

function base(overrides: Record<string, unknown> = {}) {
  return {
    preview: preview(),
    previewError: null,
    provider: 'external-iperf3' as const,
    customHost: '',
    customParsed: parsed(),
    parsedPorts: null,
    serverSelection: 'automatic' as const,
    serverId: '',
    sourceName: 'node-1',
    sourceReason: null,
    sourceActive: false,
    downloadDuration: '10',
    uploadDuration: '10',
    warmup: '2',
    streams: '4',
    reportingInterval: '500',
    connectionTimeout: '3000',
    ...overrides,
  }
}

describe('speedtest start validation', () => {
  test('accepts a valid automatic configuration', () => {
    expect(validateSpeedtestStart(base())).toBeNull()
  })

  test('rejects out-of-range numeric fields with the field label', () => {
    expect(validateSpeedtestStart(base({ downloadDuration: '0' }))).toContain(
      'Download duration must be a whole number between 1 and 30',
    )
    expect(validateSpeedtestStart(base({ streams: '9' }))).toContain('Streams')
    expect(validateSpeedtestStart(base({ reportingInterval: '50' }))).toContain(
      'Reporting interval',
    )
    expect(validateSpeedtestStart(base({ connectionTimeout: '100' }))).toContain(
      'Connection timeout',
    )
  })

  test('requires warm-up to be shorter than measured directions', () => {
    expect(validateSpeedtestStart(base({ warmup: '10' }))).toBe(
      'Warm-up must be shorter than the shortest measured direction',
    )
    expect(validateSpeedtestStart(base({ warmup: '9', downloadDuration: '10' }))).toBeNull()
  })

  test('validates custom targets and port expressions', () => {
    expect(validateSpeedtestStart(base({ provider: 'custom', customHost: ' ' }))).toBe(
      'Enter a custom hostname or IP address',
    )
    expect(
      validateSpeedtestStart(
        base({
          provider: 'custom',
          customHost: 'speed.example',
          customParsed: parsed(false, 'Invalid custom ports'),
        }),
      ),
    ).toBe('Invalid custom ports')
    expect(
      validateSpeedtestStart(base({ parsedPorts: parsed(false, 'Port expression is too long') })),
    ).toBe('Port expression is too long')
  })

  test('requires a manual server and surfaces preview/source state', () => {
    expect(validateSpeedtestStart(base({ serverSelection: 'manual', serverId: '' }))).toBe(
      'Select a server or use automatic selection',
    )
    expect(validateSpeedtestStart(base({ previewError: 'Preview unavailable' }))).toBe(
      'Preview unavailable',
    )
    expect(
      validateSpeedtestStart(
        base({ preview: preview({ canStart: false, reason: 'No eligible server' }) }),
      ),
    ).toBe('No eligible server')
    expect(validateSpeedtestStart(base({ sourceReason: 'agent offline' }))).toBe(
      'node-1 cannot run a speedtest: agent offline',
    )
    expect(validateSpeedtestStart(base({ sourceActive: true }))).toBe(
      'A speedtest is already running on the selected machine',
    )
  })

  test('prefers structural validation over remote reasons', () => {
    expect(
      validateSpeedtestStart(
        base({
          parsedPorts: parsed(false, 'bad ports'),
          previewError: 'Preview unavailable',
          sourceActive: true,
        }),
      ),
    ).toBe('bad ports')
  })
})
