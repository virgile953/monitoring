import { describe, expect, test } from 'bun:test'
import { cpuUsage, parseProcStatLine, totalCpu } from '../packages/collectors/src/linux.ts'
import { parseOsRelease } from '../packages/collectors/src/system.ts'
import { backoffDelay } from '../packages/shared/src/backoff.ts'
import { classifyInterface } from '../packages/shared/src/interfaces.ts'

describe('linux collectors', () => {
  test('parses /proc/stat aggregate and computes delta usage', () => {
    const previous = parseProcStatLine('cpu  100 0 100 800 0 0 0 0')!
    const current = parseProcStatLine('cpu  150 0 150 900 0 0 0 0')!
    expect(totalCpu(previous.times)).toBe(1000)
    expect(totalCpu(current.times)).toBe(1200)
    const usage = cpuUsage(previous.times, current.times)
    expect(usage).not.toBeNull()
    expect(usage!).toBeCloseTo(50, 5)
  })

  test('returns null usage when counters do not advance', () => {
    const stat = parseProcStatLine('cpu  1 2 3 4 5 6 7 8')!
    expect(cpuUsage(stat.times, stat.times)).toBeNull()
  })

  test('parses os-release quoting', () => {
    const parsed = parseOsRelease('NAME="Ubuntu"\nVERSION_ID="24.04"\nID=ubuntu\n')
    expect(parsed.NAME).toBe('Ubuntu')
    expect(parsed.VERSION_ID).toBe('24.04')
  })

  test('classifies common Linux interfaces', () => {
    expect(classifyInterface('lo')).toBe('loopback')
    expect(classifyInterface('tailscale0')).toBe('tailscale')
    expect(classifyInterface('docker0')).toBe('docker')
    expect(classifyInterface('eno1')).toBe('ethernet')
    expect(classifyInterface('wlan0')).toBe('wireless')
  })

  test('reconnect backoff is bounded and jittered', () => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const delay = backoffDelay(attempt, { baseMs: 1000, maxMs: 60_000 })
      expect(delay).toBeGreaterThanOrEqual(500)
      expect(delay).toBeLessThanOrEqual(60_000)
    }
  })
})
