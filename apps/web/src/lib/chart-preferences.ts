import { isTimeRangeKey, TIME_RANGES, type TimeRangeKey } from '@monitoring/shared'
import type { SmoothingStrength } from './chart-curve.ts'

export type ChartArea = 'cpuMemory' | 'storage' | 'network' | 'speedtest'

export interface ChartPreferences {
  cards: boolean
  detail: boolean
  areas: Record<ChartArea, boolean>
  ranges: TimeRangeKey[]
  strength: SmoothingStrength
}

export const DEFAULT_CHART_PREFERENCES: ChartPreferences = {
  cards: true,
  detail: true,
  areas: { cpuMemory: true, storage: false, network: false, speedtest: false },
  ranges: ['1h', '6h', '24h', '7d', '30d', '1y'],
  strength: 'light',
}

export const CHART_RANGE_OPTIONS = TIME_RANGES

const STORAGE_KEY = 'monitoring.chartPreferences'

function clonePreferences(value: ChartPreferences): ChartPreferences {
  return {
    ...value,
    areas: { ...value.areas },
    ranges: [...value.ranges],
  }
}

function boolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

export function normalizeChartPreferences(value: unknown): ChartPreferences {
  if (!value || typeof value !== 'object') return clonePreferences(DEFAULT_CHART_PREFERENCES)
  const record = value as Partial<ChartPreferences>
  const areas =
    record.areas && typeof record.areas === 'object'
      ? (record.areas as Partial<Record<ChartArea, boolean>>)
      : {}
  const ranges = Array.isArray(record.ranges)
    ? [...new Set(record.ranges.filter((item): item is TimeRangeKey => isTimeRangeKey(item)))]
    : DEFAULT_CHART_PREFERENCES.ranges
  return {
    cards: boolean(record.cards, DEFAULT_CHART_PREFERENCES.cards),
    detail: boolean(record.detail, DEFAULT_CHART_PREFERENCES.detail),
    areas: {
      cpuMemory: boolean(areas.cpuMemory, DEFAULT_CHART_PREFERENCES.areas.cpuMemory),
      storage: boolean(areas.storage, DEFAULT_CHART_PREFERENCES.areas.storage),
      network: boolean(areas.network, DEFAULT_CHART_PREFERENCES.areas.network),
      speedtest: boolean(areas.speedtest, DEFAULT_CHART_PREFERENCES.areas.speedtest),
    },
    ranges,
    strength: record.strength === 'strong' ? 'strong' : 'light',
  }
}

function storage(): Storage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

function load(): ChartPreferences {
  const target = storage()
  if (!target) return clonePreferences(DEFAULT_CHART_PREFERENCES)
  try {
    const raw = target.getItem(STORAGE_KEY)
    if (!raw) return clonePreferences(DEFAULT_CHART_PREFERENCES)
    return normalizeChartPreferences(JSON.parse(raw) as unknown)
  } catch {
    return clonePreferences(DEFAULT_CHART_PREFERENCES)
  }
}

let cached = load()
let storageListenerAttached = false
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

function attachStorageListener(): void {
  if (storageListenerAttached || typeof window === 'undefined') return
  storageListenerAttached = true
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) return
    cached = load()
    emit()
  })
}

export function getChartPreferences(): ChartPreferences {
  return cached
}

export function subscribeChartPreferences(listener: () => void): () => void {
  attachStorageListener()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function updateChartPreferences(
  patch: Partial<Omit<ChartPreferences, 'areas'>> & {
    areas?: Partial<Record<ChartArea, boolean>>
  },
): ChartPreferences {
  const next = normalizeChartPreferences({
    ...cached,
    ...patch,
    areas: { ...cached.areas, ...patch.areas },
  })
  cached = next
  const target = storage()
  if (target) {
    try {
      target.setItem(STORAGE_KEY, JSON.stringify(next))
    } catch {
      // Browser storage can be unavailable in private modes; in-memory is still useful.
    }
  }
  emit()
  return next
}

export function resetChartPreferences(): ChartPreferences {
  cached = clonePreferences(DEFAULT_CHART_PREFERENCES)
  const target = storage()
  if (target) {
    try {
      target.removeItem(STORAGE_KEY)
    } catch {
      // Ignore unavailable storage.
    }
  }
  emit()
  return cached
}

export function cardSmoothingEnabled(preferences: ChartPreferences): boolean {
  return preferences.cards
}

/**
 * Speedtest graphs use phase-relative elapsed time rather than a machine time
 * range, so they intentionally ignore the detail/range switches.
 */
export function speedtestSmoothingEnabled(preferences: ChartPreferences): boolean {
  return preferences.areas.speedtest
}

export function detailSmoothingEnabled(
  preferences: ChartPreferences,
  range: string,
  area: ChartArea,
): boolean {
  if (!preferences.detail || !preferences.areas[area]) return false
  if (range === 'custom' || !isTimeRangeKey(range) || !preferences.ranges.includes(range))
    return false
  return true
}
