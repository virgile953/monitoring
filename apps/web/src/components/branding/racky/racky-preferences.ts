import type { RackyMotionPreference } from './racky.types'

export interface RackyPreferences {
  animation: RackyMotionPreference
  visible: boolean
}

export const RACKY_PREFERENCES_STORAGE_KEY = 'rackonte-racky-preferences'
export const RACKY_PREFERENCES_EVENT = 'rackonte:racky-preferences'
export const DEFAULT_RACKY_PREFERENCES: RackyPreferences = {
  animation: 'full',
  visible: true,
}

function storageOrNull(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function readRackyPreferences(storage = storageOrNull()): RackyPreferences {
  if (!storage) return { ...DEFAULT_RACKY_PREFERENCES }
  try {
    const raw = storage.getItem(RACKY_PREFERENCES_STORAGE_KEY)
    if (!raw) return { ...DEFAULT_RACKY_PREFERENCES }
    const parsed = JSON.parse(raw) as Partial<RackyPreferences>
    const animation =
      parsed.animation === 'reduced' || parsed.animation === 'static' ? parsed.animation : 'full'
    return { animation, visible: parsed.visible !== false }
  } catch {
    return { ...DEFAULT_RACKY_PREFERENCES }
  }
}

export function writeRackyPreferences(
  preferences: RackyPreferences,
  storage = storageOrNull(),
): RackyPreferences {
  const normalized: RackyPreferences = {
    animation:
      preferences.animation === 'reduced' || preferences.animation === 'static'
        ? preferences.animation
        : 'full',
    visible: preferences.visible !== false,
  }
  try {
    storage?.setItem(RACKY_PREFERENCES_STORAGE_KEY, JSON.stringify(normalized))
  } catch {
    // Local storage can be unavailable in private browsing; preferences remain in memory.
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(RACKY_PREFERENCES_EVENT))
  }
  return normalized
}

export function updateRackyPreferences(
  patch: Partial<RackyPreferences>,
  storage = storageOrNull(),
): RackyPreferences {
  return writeRackyPreferences({ ...readRackyPreferences(storage), ...patch }, storage)
}

export function resetRackyPreferences(storage = storageOrNull()): RackyPreferences {
  return writeRackyPreferences({ ...DEFAULT_RACKY_PREFERENCES }, storage)
}

export function resolveEffectiveRackyAnimation(
  preference: RackyMotionPreference,
  systemReducedMotion: boolean,
): RackyMotionPreference {
  if (preference === 'static') return 'static'
  if (preference === 'reduced' || systemReducedMotion) return 'reduced'
  return 'full'
}
