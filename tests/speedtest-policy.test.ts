import { describe, expect, test } from 'bun:test'
import {
  automaticScore,
  ineligibleReason,
  isIpAddress,
  mergeSettings,
  pickLaunchSettings,
  regionMatches,
  serverCandidate,
  validateSettings,
} from '../apps/server/src/services/speedtest/policy.ts'
import { SpeedtestError } from '../apps/server/src/services/speedtest-errors.ts'
import type { SpeedtestServerDTO, SpeedtestSettingsDTO } from '../packages/protocol/src/index.ts'
import { DEFAULT_SPEEDTEST_SETTINGS } from '../packages/protocol/src/index.ts'

function settings(patch: Partial<SpeedtestSettingsDTO> = {}): SpeedtestSettingsDTO {
  return { ...DEFAULT_SPEEDTEST_SETTINGS, ...patch }
}

function server(patch: Partial<SpeedtestServerDTO> = {}): SpeedtestServerDTO {
  return {
    id: 'server-a',
    name: 'Server A',
    provider: 'external-iperf3',
    host: 'iperf.example.test',
    portExpression: '5200-5202',
    transports: ['tcp', 'udp'],
    country: 'FR',
    city: 'Paris',
    region: 'Ile-de-France',
    capacityMbps: 10_000,
    ipVersions: ['4', '6'],
    directions: ['download', 'upload'],
    maxDurationSeconds: 30,
    maxStreams: 16,
    maxBitrateMbps: null,
    priority: 10,
    enabled: true,
    classification: 'public',
    documentationUrl: null,
    notes: null,
    builtin: true,
    createdAt: 0,
    updatedAt: 0,
    ...patch,
  }
}

function expectInvalid(fn: () => void, code = 'invalid_configuration') {
  try {
    fn()
    throw new Error('expected validation failure')
  } catch (error) {
    expect(error).toBeInstanceOf(SpeedtestError)
    expect((error as SpeedtestError).code).toBe(code)
  }
}

describe('speedtest settings merge', () => {
  test('applies global, machine and launch precedence', () => {
    const merged = mergeSettings(
      settings({ streams: 4, direction: 'both' }),
      { streams: 6, direction: 'download' },
      { streams: 8 },
      'external-iperf3',
      null,
    )
    expect(merged.streams).toBe(8)
    expect(merged.direction).toBe('download')
  })

  test('clamps launch values to global limits', () => {
    const merged = mergeSettings(
      settings({
        maxDurationSeconds: 20,
        maxStreams: 8,
        maxEstimatedTrafficBytes: 1_000,
        maxAggregateBitrateMbps: 500,
        warmupSeconds: 5,
        retry: { ...DEFAULT_SPEEDTEST_SETTINGS.retry, maxPortAttempts: 99 },
      }),
      {},
      {
        downloadDurationSeconds: 60,
        uploadDurationSeconds: 60,
        streams: 64,
        reportingIntervalMs: 1,
        connectionTimeoutMs: 99,
        warmupSeconds: 30,
        retry: { ...DEFAULT_SPEEDTEST_SETTINGS.retry, maxPortAttempts: 99 },
      },
      'external-iperf3',
      null,
    )
    expect(merged.downloadDurationSeconds).toBe(20)
    expect(merged.uploadDurationSeconds).toBe(20)
    expect(merged.streams).toBe(8)
    expect(merged.reportingIntervalMs).toBe(100)
    expect(merged.connectionTimeoutMs).toBe(500)
    expect(merged.warmupSeconds).toBe(19)
    expect(merged.retry.maxPortAttempts).toBe(50)
  })

  test('cannot raise traffic or bitrate above the global ceiling', () => {
    const merged = mergeSettings(
      settings({ maxEstimatedTrafficBytes: 5_000, maxAggregateBitrateMbps: 100 }),
      { maxEstimatedTrafficBytes: 50_000, maxAggregateBitrateMbps: 1_000 },
      {},
      'external-iperf3',
      null,
    )
    expect(merged.maxEstimatedTrafficBytes).toBe(5_000)
    expect(merged.maxAggregateBitrateMbps).toBe(100)
  })

  test('maps custom provider through the iperf3 transport path', () => {
    const merged = mergeSettings(settings(), {}, {}, 'custom', null)
    expect(merged.provider).toBe('external-iperf3')
  })

  test('keeps a globally preferred server when launch has none', () => {
    const merged = mergeSettings(
      settings({ preferredServerId: 'global-server' }),
      {},
      {},
      'external-iperf3',
      null,
    )
    expect(merged.preferredServerId).toBe('global-server')
  })
})

describe('speedtest settings validation', () => {
  test('accepts defaults', () => {
    expect(() => validateSettings(settings())).not.toThrow()
  })

  test('rejects invalid enums', () => {
    expectInvalid(() => validateSettings(settings({ provider: 'nope' as never })))
    expectInvalid(() => validateSettings(settings({ transport: 'sctp' as never })))
    expectInvalid(() => validateSettings(settings({ direction: 'sideways' as never })))
    expectInvalid(() => validateSettings(settings({ ipVersion: '5' as never })))
    expectInvalid(() => validateSettings(settings({ serverSelection: 'fastest' as never })))
  })

  test('requires explicit bitrate for UDP', () => {
    expectInvalid(() =>
      validateSettings(settings({ transport: 'udp', maxAggregateBitrateMbps: null })),
    )
    expect(() =>
      validateSettings(settings({ transport: 'udp', maxAggregateBitrateMbps: 100 })),
    ).not.toThrow()
  })

  test('requires a preferred server for manual selection', () => {
    expectInvalid(() =>
      validateSettings(settings({ serverSelection: 'manual', preferredServerId: null })),
    )
    expect(() =>
      validateSettings(settings({ serverSelection: 'manual', preferredServerId: 'server-a' })),
    ).not.toThrow()
  })

  test('rejects invalid durations, streams and intervals', () => {
    expectInvalid(() => validateSettings(settings({ downloadDurationSeconds: 0 })))
    expectInvalid(() => validateSettings(settings({ uploadDurationSeconds: 61 })))
    expectInvalid(() => validateSettings(settings({ warmupSeconds: -1 })))
    expectInvalid(() => validateSettings(settings({ streams: 0 })))
    expectInvalid(() => validateSettings(settings({ streams: 17 })))
    expectInvalid(() => validateSettings(settings({ reportingIntervalMs: 50 })))
    expectInvalid(() => validateSettings(settings({ connectionTimeoutMs: 100 })))
    expectInvalid(() => validateSettings(settings({ maxServersAttempted: 0 })))
    expectInvalid(() => validateSettings(settings({ selectionDeadlineMs: 500 })))
  })

  test('rejects invalid retry policy', () => {
    expectInvalid(() =>
      validateSettings(
        settings({
          retry: {
            ...DEFAULT_SPEEDTEST_SETTINGS.retry,
            minRetryDelayMs: 2_000,
            maxRetryDelayMs: 1_000,
          },
        }),
      ),
    )
    expectInvalid(() =>
      validateSettings({
        ...settings(),
        retry: { ...DEFAULT_SPEEDTEST_SETTINGS.retry, onBusy: 'yes' as never },
      }),
    )
  })

  test('rejects high-bandwidth threshold above traffic ceiling', () => {
    expectInvalid(() =>
      validateSettings(
        settings({ maxEstimatedTrafficBytes: 100, highBandwidthThresholdBytes: 200 }),
      ),
    )
  })

  test('rejects malformed trusted CIDRs', () => {
    expectInvalid(() => validateSettings(settings({ trustedPrivateCidrs: ['not-a-cidr'] })))
    expect(() => validateSettings(settings({ trustedPrivateCidrs: ['10.0.0.0/8'] }))).not.toThrow()
  })
})

describe('speedtest candidate policy', () => {
  test('expands the declared port expression', () => {
    const candidate = serverCandidate(server(), settings())
    expect(candidate.ports).toEqual([5200, 5201, 5202])
    expect(candidate.serverId).toBe('server-a')
    expect(candidate.transport).toBe('tcp')
  })

  test('returns no ports for an invalid expression', () => {
    const candidate = serverCandidate(server({ portExpression: '0-999999' }), settings())
    expect(candidate.ports).toEqual([])
  })

  test('reports eligibility reasons in policy order', () => {
    expect(ineligibleReason(server({ enabled: false }), settings())).toBe('disabled')
    expect(ineligibleReason(server({ transports: ['udp'] }), settings())).toBe('transport')
    expect(ineligibleReason(server({ ipVersions: ['6'] }), settings({ ipVersion: '4' }))).toBe(
      'ip-version',
    )
    expect(ineligibleReason(server({ directions: ['upload'] }), settings())).toBe(
      'download-direction',
    )
    expect(
      ineligibleReason(server({ directions: ['download'] }), settings({ direction: 'upload' })),
    ).toBe('upload-direction')
    expect(ineligibleReason(server({ classification: 'trusted-private' }), settings())).toBe(
      'private-policy',
    )
    expect(ineligibleReason(server({ portExpression: '' }), settings())).toBe('invalid-ports')
    expect(ineligibleReason(server(), settings())).toBeNull()
  })

  test('allows private servers when explicitly permitted', () => {
    expect(
      ineligibleReason(
        server({ classification: 'trusted-private' }),
        settings({ allowPrivateTargets: true }),
      ),
    ).toBeNull()
  })

  test('scores region, capacity, history and failures', () => {
    const base = automaticScore(server(), settings({ preferredRegion: '' }), null, undefined)
    const regional = automaticScore(
      server(),
      settings({ preferredRegion: 'France' }),
      null,
      undefined,
    )
    expect(regional).toBeGreaterThan(base)
    const withSuccess = automaticScore(server(), settings({ preferredRegion: '' }), null, {
      latencyMs: 10,
      lastSuccessAt: 1,
      recentFailures: 0,
      recentBusy: 0,
    })
    expect(withSuccess).toBeGreaterThan(base)
    const withFailures = automaticScore(server(), settings({ preferredRegion: '' }), null, {
      latencyMs: null,
      lastSuccessAt: null,
      recentFailures: 2,
      recentBusy: 1,
    })
    expect(withFailures).toBeLessThan(base)
  })

  test('matches countries and aliases case-insensitively', () => {
    expect(regionMatches(server(), 'france')).toBe(true)
    expect(regionMatches(server(), 'FR')).toBe(true)
    expect(regionMatches(server(), 'Paris')).toBe(true)
    expect(regionMatches(server(), '')).toBe(false)
    expect(
      regionMatches(server({ country: 'DE', city: 'Berlin', region: 'Berlin' }), 'France'),
    ).toBe(false)
  })
})

describe('speedtest launch and host helpers', () => {
  test('copies only launchable fields', () => {
    const picked = pickLaunchSettings({
      streams: 3,
      direction: 'upload',
      provider: 'internal-http',
      serverSelection: 'manual',
      preferredServerId: 'server-a',
    })
    expect(picked).toEqual({
      streams: 3,
      direction: 'upload',
      provider: 'internal-http',
      serverSelection: 'manual',
      preferredServerId: 'server-a',
    })
  })

  test('does not copy custom provider or manual selection without a server', () => {
    const picked = pickLaunchSettings({
      provider: 'custom',
      serverSelection: 'manual',
      preferredServerId: undefined,
    })
    expect(picked.provider).toBeUndefined()
    expect(picked.preferredServerId).toBeUndefined()
  })

  test('recognizes IPv4 and IPv6 host literals', () => {
    expect(isIpAddress('192.0.2.10')).toBe(true)
    expect(isIpAddress('2001:db8::1')).toBe(true)
    expect(isIpAddress('iperf.example.test')).toBe(false)
  })
})
