import { beforeEach, describe, expect, test } from 'bun:test'
import {
  cardSmoothingEnabled,
  DEFAULT_CHART_PREFERENCES,
  detailSmoothingEnabled,
  getChartPreferences,
  normalizeChartPreferences,
  resetChartPreferences,
  speedtestSmoothingEnabled,
  updateChartPreferences,
} from '../apps/web/src/lib/chart-preferences.ts'

const STORAGE_KEY = 'monitoring.chartPreferences'

class MemoryStorage {
  private values = new Map<string, string>()

  getItem(key: string) {
    return this.values.get(key) ?? null
  }

  setItem(key: string, value: string) {
    this.values.set(key, value)
  }

  removeItem(key: string) {
    this.values.delete(key)
  }
}

function useStorage(store: MemoryStorage) {
  const target = globalThis as unknown as { window?: { localStorage: MemoryStorage } }
  target.window = { localStorage: store }
}

function clearStorage() {
  const target = globalThis as unknown as { window?: unknown }
  delete target.window
}

beforeEach(() => {
  clearStorage()
  resetChartPreferences()
})

describe('chart preferences', () => {
  test('normalizes missing and invalid values', () => {
    expect(normalizeChartPreferences(null)).toEqual(DEFAULT_CHART_PREFERENCES)
    expect(normalizeChartPreferences({ cards: false, ranges: [] })).toMatchObject({
      cards: false,
      ranges: [],
      strength: 'light',
    })
    expect(
      normalizeChartPreferences({
        ranges: ['6h', 'not-a-range', '6h', '24h'],
        strength: 'maximum',
      }),
    ).toMatchObject({ ranges: ['6h', '24h'], strength: 'light' })
    expect(normalizeChartPreferences({ strength: 'strong' }).strength).toBe('strong')
  })

  test('preserves an explicit empty range selection', () => {
    const normalized = normalizeChartPreferences({ ranges: [] })
    expect(normalized.ranges).toEqual([])
    expect(normalized.detail).toBe(true)
  })

  test('gates card curves by toggle', () => {
    expect(cardSmoothingEnabled(DEFAULT_CHART_PREFERENCES)).toBe(true)
    expect(
      cardSmoothingEnabled({
        ...DEFAULT_CHART_PREFERENCES,
        cards: false,
      }),
    ).toBe(false)
  })

  test('gates detail curves by area and range', () => {
    const preferences = {
      ...DEFAULT_CHART_PREFERENCES,
      areas: { cpuMemory: true, storage: true, network: false, speedtest: false },
    }
    expect(detailSmoothingEnabled(preferences, '24h', 'cpuMemory')).toBe(true)
    expect(detailSmoothingEnabled(preferences, '1h', 'storage')).toBe(true)
    expect(detailSmoothingEnabled(preferences, '24h', 'network')).toBe(false)
    expect(detailSmoothingEnabled(preferences, '5m', 'cpuMemory')).toBe(false)
    expect(detailSmoothingEnabled(preferences, 'custom', 'cpuMemory')).toBe(false)
    expect(detailSmoothingEnabled({ ...preferences, detail: false }, '24h', 'cpuMemory')).toBe(
      false,
    )
  })

  test('gates speedtest curves independently of detail ranges', () => {
    const enabled = {
      ...DEFAULT_CHART_PREFERENCES,
      detail: false,
      ranges: [],
      areas: { ...DEFAULT_CHART_PREFERENCES.areas, speedtest: true },
    }
    expect(speedtestSmoothingEnabled(enabled)).toBe(true)
    expect(
      speedtestSmoothingEnabled({
        ...enabled,
        areas: { ...enabled.areas, speedtest: false },
      }),
    ).toBe(false)
  })

  test('persists, merges areas, and resets preferences', () => {
    const store = new MemoryStorage()
    useStorage(store)

    const updated = updateChartPreferences({
      cards: false,
      ranges: [],
      areas: { storage: true },
    })
    expect(updated.cards).toBe(false)
    expect(updated.ranges).toEqual([])
    expect(updated.areas).toEqual({
      cpuMemory: true,
      storage: true,
      network: false,
      speedtest: false,
    })
    expect(JSON.parse(store.getItem(STORAGE_KEY) ?? '{}')).toMatchObject({
      cards: false,
      ranges: [],
      areas: { cpuMemory: true, storage: true, network: false, speedtest: false },
    })

    const reset = resetChartPreferences()
    expect(reset).toEqual(DEFAULT_CHART_PREFERENCES)
    expect(store.getItem(STORAGE_KEY)).toBeNull()
    expect(getChartPreferences()).toEqual(DEFAULT_CHART_PREFERENCES)

    clearStorage()
  })
})
