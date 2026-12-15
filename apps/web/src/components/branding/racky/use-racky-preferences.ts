import { useCallback, useSyncExternalStore } from 'react'
import type { RackyMotionPreference } from './racky.types'
import {
  DEFAULT_RACKY_PREFERENCES,
  RACKY_PREFERENCES_EVENT,
  RACKY_PREFERENCES_STORAGE_KEY,
  type RackyPreferences,
  readRackyPreferences,
  resetRackyPreferences,
  resolveEffectiveRackyAnimation,
  updateRackyPreferences,
} from './racky-preferences'

let cachedRaw: string | null | undefined
let cachedPreferences: RackyPreferences = { ...DEFAULT_RACKY_PREFERENCES }

function createSharedSubscription(attach: (notify: () => void) => () => void): {
  subscribe: (listener: () => void) => () => void
} {
  const listeners = new Set<() => void>()
  let detach: (() => void) | null = null
  return {
    subscribe(listener) {
      listeners.add(listener)
      if (!detach) {
        detach = attach(() => {
          for (const current of [...listeners]) current()
        })
      }
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          detach?.()
          detach = null
        }
      }
    },
  }
}

const preferenceSubscription = createSharedSubscription((notify) => {
  if (typeof window === 'undefined') return () => undefined
  const onStorage = (event: StorageEvent) => {
    if (event.key === RACKY_PREFERENCES_STORAGE_KEY || event.key === null) {
      cachedRaw = undefined
      notify()
    }
  }
  const onChanged = () => {
    cachedRaw = undefined
    notify()
  }
  window.addEventListener(RACKY_PREFERENCES_EVENT, onChanged)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(RACKY_PREFERENCES_EVENT, onChanged)
    window.removeEventListener('storage', onStorage)
  }
})

const reducedMotionSubscription = createSharedSubscription((notify) => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => undefined
  }
  const media = window.matchMedia('(prefers-reduced-motion: reduce)')
  media.addEventListener('change', notify)
  return () => media.removeEventListener('change', notify)
})

const visibilitySubscription = createSharedSubscription((notify) => {
  if (typeof document === 'undefined') return () => undefined
  document.addEventListener('visibilitychange', notify)
  return () => document.removeEventListener('visibilitychange', notify)
})

function getSnapshot(): RackyPreferences {
  let raw: string | null = null
  try {
    raw =
      typeof localStorage === 'undefined'
        ? null
        : localStorage.getItem(RACKY_PREFERENCES_STORAGE_KEY)
  } catch {
    raw = null
  }
  if (raw === cachedRaw) return cachedPreferences
  cachedRaw = raw
  cachedPreferences = readRackyPreferences()
  return cachedPreferences
}

function getServerSnapshot(): RackyPreferences {
  return DEFAULT_RACKY_PREFERENCES
}

export function useRackyPreferences(): {
  preferences: RackyPreferences
  update: (patch: Partial<RackyPreferences>) => void
  reset: () => void
} {
  const preferences = useSyncExternalStore(
    preferenceSubscription.subscribe,
    getSnapshot,
    getServerSnapshot,
  )
  const update = useCallback((patch: Partial<RackyPreferences>) => {
    updateRackyPreferences(patch)
  }, [])
  const reset = useCallback(() => {
    resetRackyPreferences()
  }, [])
  return { preferences, update, reset }
}

function getReducedMotionSnapshot(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    reducedMotionSubscription.subscribe,
    getReducedMotionSnapshot,
    () => false,
  )
}

export function useDocumentVisibility(): boolean {
  return useSyncExternalStore(
    visibilitySubscription.subscribe,
    () => (typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'),
    () => true,
  )
}

export function useEffectiveRackyMotionPreference(): RackyMotionPreference {
  const { preferences } = useRackyPreferences()
  const reduced = usePrefersReducedMotion()
  return resolveEffectiveRackyAnimation(preferences.animation, reduced)
}
