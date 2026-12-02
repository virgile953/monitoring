import { describe, expect, test } from 'bun:test'
import {
  DEFAULT_TIME_RANGE_PREFERENCE,
  isCompleteCustomRange,
  isMachineTab,
  machineTabKey,
  normalizeTimeRangePreference,
  readMachineTab,
  readStoredTimeRange,
  readTimeRangeScope,
  TIME_RANGE_GLOBAL_KEY,
  TIME_RANGE_SCOPE_KEY,
  timeRangeMachineKey,
  writeMachineTab,
  writeStoredTimeRange,
  writeTimeRangeScope,
} from '../apps/web/src/lib/machine-preferences.ts'

class MemoryStorage {
  private values = new Map<string, string>()

  getItem(key: string) {
    return this.values.get(key) ?? null
  }

  setItem(key: string, value: string) {
    this.values.set(key, value)
  }
}

describe('time range preferences', () => {
  test('normalizes invalid and valid stored preferences', () => {
    expect(normalizeTimeRangePreference(null)).toEqual(DEFAULT_TIME_RANGE_PREFERENCE)
    expect(normalizeTimeRangePreference({ range: 'bogus' }).range).toBe('1h')
    expect(normalizeTimeRangePreference({ range: '6h', customFrom: 'x', customTo: 'y' })).toEqual({
      range: '6h',
      customFrom: 'x',
      customTo: 'y',
    })
    expect(normalizeTimeRangePreference({ range: 'custom' }).range).toBe('custom')
  })

  test('requires a complete, ordered custom range', () => {
    const preference = {
      range: 'custom' as const,
      customFrom: '2026-12-01T00:00',
      customTo: '2026-12-01T06:00',
    }
    expect(isCompleteCustomRange(preference)).toBe(true)
    expect(isCompleteCustomRange({ ...preference, customTo: preference.customFrom })).toBe(false)
    expect(isCompleteCustomRange({ ...preference, customTo: '' })).toBe(false)
  })

  test('persists global and machine preferences independently', () => {
    const storage = new MemoryStorage()
    writeStoredTimeRange(storage, TIME_RANGE_GLOBAL_KEY, {
      range: '24h',
      customFrom: '',
      customTo: '',
    })
    writeStoredTimeRange(storage, timeRangeMachineKey('machine-a'), {
      range: '15m',
      customFrom: '',
      customTo: '',
    })
    writeStoredTimeRange(storage, timeRangeMachineKey('machine-b'), {
      range: '30d',
      customFrom: '',
      customTo: '',
    })

    expect(readStoredTimeRange(storage, TIME_RANGE_GLOBAL_KEY).range).toBe('24h')
    expect(readStoredTimeRange(storage, timeRangeMachineKey('machine-a')).range).toBe('15m')
    expect(readStoredTimeRange(storage, timeRangeMachineKey('machine-b')).range).toBe('30d')
  })

  test('falls back when a stored custom range is incomplete', () => {
    const storage = new MemoryStorage()
    storage.setItem(
      TIME_RANGE_GLOBAL_KEY,
      JSON.stringify({ range: 'custom', customFrom: '', customTo: '' }),
    )
    expect(readStoredTimeRange(storage, TIME_RANGE_GLOBAL_KEY).range).toBe('1h')
  })

  test('persists global versus per-machine scope', () => {
    const storage = new MemoryStorage()
    expect(readTimeRangeScope(storage)).toBe('global')
    writeTimeRangeScope(storage, 'machine')
    expect(storage.getItem(TIME_RANGE_SCOPE_KEY)).toBe('machine')
    expect(readTimeRangeScope(storage)).toBe('machine')
  })
})

describe('machine tab preferences', () => {
  test('persists tabs per machine and validates tab values', () => {
    const storage = new MemoryStorage()
    expect(readMachineTab(storage, 'machine-a')).toBe('overview')
    writeMachineTab(storage, 'machine-a', 'storage')
    writeMachineTab(storage, 'machine-b', 'network')
    expect(readMachineTab(storage, 'machine-a')).toBe('storage')
    expect(readMachineTab(storage, 'machine-b')).toBe('network')
    expect(machineTabKey('machine-a')).not.toBe(machineTabKey('machine-b'))
    expect(isMachineTab('storage')).toBe(true)
    expect(isMachineTab('not-a-tab')).toBe(false)
  })

  test('ignores an invalid stored tab', () => {
    const storage = new MemoryStorage()
    storage.setItem(machineTabKey('machine-a'), 'not-a-tab')
    expect(readMachineTab(storage, 'machine-a')).toBe('overview')
  })
})
