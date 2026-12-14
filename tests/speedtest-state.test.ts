import { describe, expect, test } from 'bun:test'
import {
  classifySpeedtestErrorText,
  MAX_ATTEMPTS,
  portOrNull,
  sanitizeAttempts,
  sanitizeFallbacks,
  terminalStatus,
} from '../apps/server/src/modules/speedtests/state.ts'

describe('speedtest result normalization', () => {
  test('maps terminal phases to stored statuses', () => {
    expect(terminalStatus('complete')).toBe('completed')
    expect(terminalStatus('cancelled')).toBe('cancelled')
    expect(terminalStatus('timed_out')).toBe('timed_out')
    expect(terminalStatus('failed')).toBe('failed')
    expect(terminalStatus('running')).toBe('failed')
  })

  test('classifies common iperf3 failures', () => {
    expect(classifySpeedtestErrorText('the server is busy running a test')).toBe('SERVER_BUSY')
    expect(classifySpeedtestErrorText('connect: Connection refused')).toBe('CONNECTION_REFUSED')
    expect(classifySpeedtestErrorText('Name or service not known')).toBe('DNS_FAILURE')
    expect(classifySpeedtestErrorText('iperf3: not found in PATH')).toBe('IPERF3_NOT_INSTALLED')
    expect(classifySpeedtestErrorText('operation timed out')).toBe('TEST_TIMEOUT')
    expect(classifySpeedtestErrorText('')).toBe('UNKNOWN_ERROR')
    expect(classifySpeedtestErrorText(null)).toBe('UNKNOWN_ERROR')
  })

  test('keeps only well-formed attempts and bounds their size', () => {
    const entries = Array.from({ length: MAX_ATTEMPTS + 10 }, (_, index) => ({
      serverId: `server-${index}`,
      host: 'speedtest.example.com',
      port: 5201,
      phase: 'download',
      at: 1_700_000_000_000,
      connected: true,
    }))
    entries.push({ ...entries[0]!, port: 'not-a-port' } as never)
    const sanitized = sanitizeAttempts(entries)
    expect(sanitized).toHaveLength(MAX_ATTEMPTS)
    expect(sanitized[0]).toMatchObject({ serverId: 'server-0', phase: 'download', connected: true })
    expect(sanitizeAttempts('not-an-array')).toEqual([])
  })

  test('normalizes unknown attempt phases to selecting', () => {
    const [attempt] = sanitizeAttempts([
      { serverId: 'a', host: 'h', port: 1, phase: 'unknown', at: 1 },
    ])
    expect(attempt?.phase).toBe('selecting')
    expect(attempt?.connected).toBe(false)
  })

  test('sanitizes fallback events', () => {
    expect(
      sanitizeFallbacks([
        { fromServerId: 'a', fromServerName: 'A', toServerId: 'b', toServerName: 'B', at: 1 },
        { fromServerId: 'a' },
      ]),
    ).toEqual([
      {
        fromServerId: 'a',
        fromServerName: 'A',
        toServerId: 'b',
        toServerName: 'B',
        reason: '',
        at: 1,
      },
    ])
    expect(sanitizeFallbacks(null)).toEqual([])
  })

  test('rejects out-of-range ports', () => {
    expect(portOrNull(5201)).toBe(5201)
    expect(portOrNull(0)).toBeNull()
    expect(portOrNull(65_536)).toBeNull()
    expect(portOrNull(5201.5)).toBeNull()
    expect(portOrNull('5201')).toBeNull()
    expect(portOrNull(Number.NaN)).toBeNull()
  })
})
