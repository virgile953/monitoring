import { describe, expect, test } from 'bun:test'
import { cpuUsage, parseProcStatLine, totalCpu } from '../packages/collectors/src/linux.ts'
import {
  collectProcesses,
  parseProcessStat,
  processCpuPct,
} from '../packages/collectors/src/processes.ts'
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

  test('parses /proc stat process names containing spaces and parentheses', () => {
    const fields = Array(22).fill('0')
    fields[0] = 'S'
    fields[11] = '120'
    fields[12] = '30'
    fields[17] = '7'
    fields[19] = '500'
    fields[21] = '640'
    const parsed = parseProcessStat(`4242 (worker (pool) name) ${fields.join(' ')}\n`)
    expect(parsed).toEqual({
      pid: 4242,
      name: 'worker (pool) name',
      state: 'S',
      ticks: 150,
      threads: 7,
      startTicks: 500,
      rssPages: 640,
    })
  })

  test('calculates per-process CPU against elapsed total CPU ticks', () => {
    expect(processCpuPct(100, 150, 100, 4)).toBe(200)
    expect(processCpuPct(null, 150, 100, 4)).toBeNull()
    expect(processCpuPct(200, 100, 100, 4)).toBeNull()
    expect(processCpuPct(100, 150, 0, 4)).toBeNull()
  })

  test('collects real processes from /proc with bounded, truthful values', async () => {
    const collection = await collectProcesses()
    expect(collection.totalProcessCount).toBeGreaterThan(0)
    expect(collection.processes.length).toBeGreaterThan(0)
    expect(collection.processes.length).toBeLessThanOrEqual(160)
    for (const process of collection.processes) {
      expect(process.pid).toBeGreaterThan(0)
      expect(process.memoryBytes).toBeGreaterThanOrEqual(0)
      expect(process.memoryPct).toBeGreaterThanOrEqual(0)
      expect(process.memoryPct).toBeLessThanOrEqual(100)
      expect(process.command.length).toBeGreaterThan(0)
      expect(process.command).not.toContain('\u0000')
    }
  })
})
