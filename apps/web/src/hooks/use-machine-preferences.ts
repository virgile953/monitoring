import { useCallback, useState } from 'react'
import {
  type MachineTab,
  readMachineTab,
  readStoredTimeRange,
  readTimeRangeScope,
  TIME_RANGE_GLOBAL_KEY,
  type TimeRangePreference,
  type TimeRangeScope,
  timeRangeMachineKey,
  writeMachineTab,
  writeStoredTimeRange,
  writeTimeRangeScope,
} from '@/lib/machine-preferences'

function browserStorage(kind: 'local' | 'session'): Storage | null {
  if (typeof window === 'undefined') return null
  try {
    return kind === 'local' ? window.localStorage : window.sessionStorage
  } catch {
    return null
  }
}

interface MachinePreferenceState {
  machineId: string
  preference: TimeRangePreference
}

export function useTimeRangePreference(machineId: string) {
  const local = browserStorage('local')
  const [globalPreference, setGlobalPreference] = useState<TimeRangePreference>(() =>
    readStoredTimeRange(local, TIME_RANGE_GLOBAL_KEY),
  )
  const [scope, setScope] = useState<TimeRangeScope>(() => readTimeRangeScope(local))
  const [machineState, setMachineState] = useState<MachinePreferenceState>(() => ({
    machineId,
    preference: readStoredTimeRange(local, timeRangeMachineKey(machineId), globalPreference),
  }))

  const machinePreference =
    machineState.machineId === machineId
      ? machineState.preference
      : readStoredTimeRange(local, timeRangeMachineKey(machineId), globalPreference)
  const preference = scope === 'global' ? globalPreference : machinePreference

  const updatePreference = useCallback(
    (patch: Partial<TimeRangePreference>) => {
      const next = { ...preference, ...patch }
      if (scope === 'global') {
        setGlobalPreference(next)
        writeStoredTimeRange(local, TIME_RANGE_GLOBAL_KEY, next)
      } else {
        setMachineState({ machineId, preference: next })
        writeStoredTimeRange(local, timeRangeMachineKey(machineId), next)
      }
    },
    [local, machineId, preference, scope],
  )

  const setGlobalScope = useCallback(
    (nextScope: boolean) => {
      const next: TimeRangeScope = nextScope ? 'global' : 'machine'
      setScope(next)
      writeTimeRangeScope(local, next)
      if (next === 'global') {
        setGlobalPreference(preference)
        writeStoredTimeRange(local, TIME_RANGE_GLOBAL_KEY, preference)
      } else {
        setMachineState({ machineId, preference })
        writeStoredTimeRange(local, timeRangeMachineKey(machineId), preference)
      }
    },
    [local, machineId, preference],
  )

  return {
    preference,
    globalScope: scope === 'global',
    updatePreference,
    setGlobalScope,
  }
}

interface MachineTabState {
  machineId: string
  tab: MachineTab
}

export function useMachineTab(machineId: string) {
  const session = browserStorage('session')
  const [state, setState] = useState<MachineTabState>(() => ({
    machineId,
    tab: readMachineTab(session, machineId),
  }))
  const tab = state.machineId === machineId ? state.tab : readMachineTab(session, machineId)

  const setTab = useCallback(
    (next: MachineTab) => {
      setState({ machineId, tab: next })
      writeMachineTab(session, machineId, next)
    },
    [machineId, session],
  )

  return [tab, setTab] as const
}
