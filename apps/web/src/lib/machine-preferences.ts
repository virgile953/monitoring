import { isTimeRangeKey, type TimeRangeKey } from '@monitoring/shared'

export type TimeRangeSelection = TimeRangeKey | 'custom'

export interface TimeRangePreference {
  range: TimeRangeSelection
  customFrom: string
  customTo: string
}

export const DEFAULT_TIME_RANGE_PREFERENCE: TimeRangePreference = {
  range: '1h',
  customFrom: '',
  customTo: '',
}

export const TIME_RANGE_GLOBAL_KEY = 'monitoring.timeRange.global'
export const TIME_RANGE_SCOPE_KEY = 'monitoring.timeRange.scope'
export const timeRangeMachineKey = (machineId: string) =>
  `monitoring.timeRange.machine.${encodeURIComponent(machineId)}`

export type TimeRangeScope = 'global' | 'machine'

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>

function parseDate(value: string): number | null {
  if (!value) return null
  const timestamp = new Date(value).getTime()
  return Number.isFinite(timestamp) ? timestamp : null
}

export function isCompleteCustomRange(preference: TimeRangePreference): boolean {
  if (preference.range !== 'custom') return false
  const from = parseDate(preference.customFrom)
  const to = parseDate(preference.customTo)
  return from !== null && to !== null && from < to
}

export function normalizeTimeRangePreference(value: unknown): TimeRangePreference {
  if (!value || typeof value !== 'object') return DEFAULT_TIME_RANGE_PREFERENCE
  const input = value as Partial<TimeRangePreference>
  const range: TimeRangeSelection =
    input.range === 'custom' || (typeof input.range === 'string' && isTimeRangeKey(input.range))
      ? input.range
      : DEFAULT_TIME_RANGE_PREFERENCE.range
  return {
    range,
    customFrom: typeof input.customFrom === 'string' ? input.customFrom : '',
    customTo: typeof input.customTo === 'string' ? input.customTo : '',
  }
}

export function readStoredTimeRange(
  storage: StorageLike | null,
  key: string,
  fallback: TimeRangePreference = DEFAULT_TIME_RANGE_PREFERENCE,
): TimeRangePreference {
  if (!storage) return fallback
  try {
    const raw = storage.getItem(key)
    if (!raw) return fallback
    const preference = normalizeTimeRangePreference(JSON.parse(raw))
    if (preference.range === 'custom' && !isCompleteCustomRange(preference)) return fallback
    return preference
  } catch {
    return fallback
  }
}

export function writeStoredTimeRange(
  storage: StorageLike | null,
  key: string,
  preference: TimeRangePreference,
): void {
  if (!storage) return
  try {
    storage.setItem(key, JSON.stringify(preference))
  } catch {
    // Browsers can block storage (private mode, quota); the app still works for this session.
  }
}

export function readTimeRangeScope(storage: StorageLike | null): TimeRangeScope {
  if (!storage) return 'global'
  try {
    return storage.getItem(TIME_RANGE_SCOPE_KEY) === 'machine' ? 'machine' : 'global'
  } catch {
    return 'global'
  }
}

export function writeTimeRangeScope(storage: StorageLike | null, scope: TimeRangeScope): void {
  if (!storage) return
  try {
    storage.setItem(TIME_RANGE_SCOPE_KEY, scope)
  } catch {
    // Ignore blocked storage.
  }
}

export const MACHINE_TAB_VALUES = [
  'overview',
  'cpu-memory',
  'processes',
  'storage',
  'network',
  'speedtest',
  'hardware',
  'containers',
  'services',
  'operations',
  'agent',
  'events',
  'configuration',
  'settings',
] as const

export type MachineTab = (typeof MACHINE_TAB_VALUES)[number]

export function isMachineTab(value: string): value is MachineTab {
  return MACHINE_TAB_VALUES.includes(value as MachineTab)
}

export const machineTabKey = (machineId: string) =>
  `monitoring.machineTab.${encodeURIComponent(machineId)}`

export function readMachineTab(storage: StorageLike | null, machineId: string): MachineTab {
  if (!storage) return 'overview'
  try {
    const value = storage.getItem(machineTabKey(machineId))
    return value && isMachineTab(value) ? value : 'overview'
  } catch {
    return 'overview'
  }
}

export function writeMachineTab(
  storage: StorageLike | null,
  machineId: string,
  tab: MachineTab,
): void {
  if (!storage) return
  try {
    storage.setItem(machineTabKey(machineId), tab)
  } catch {
    // Ignore blocked storage.
  }
}
