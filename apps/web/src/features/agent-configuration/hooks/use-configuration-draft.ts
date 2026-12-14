import type { MachineConfigurationDTO } from '@monitoring/protocol'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  type ConfigurationBaseline,
  computeDraftConflicts,
  draftFieldValue,
  draftTouchedFields,
  dropDraftFields,
  emptySettingsDraft,
  normalizeProfileSelection,
  patchFieldValue,
  type SettingsDraft,
  sameConfigurationBaseline,
} from '../draft-utils'

export interface DraftConflictDetail {
  field: string
  original: unknown
  latest: unknown
  draft: unknown
}

function snapshotOf(config: MachineConfigurationDTO): ConfigurationBaseline {
  return {
    machineId: config.machineId,
    version: config.version,
    profileId: config.profileId,
    profileName: config.profileName,
    overrides: config.overrides,
    resolvedConfig: config.resolvedConfig,
    desiredRevision: config.desiredRevision,
    desiredDigest: config.desiredDigest,
    generation: config.generation,
  }
}

export function useConfigurationDraft(config?: MachineConfigurationDTO) {
  const [overrideDraft, setOverrideDraftState] = useState<SettingsDraft>(emptySettingsDraft)
  const [profileDraft, setProfileDraftState] = useState('__none__')
  const [overrideDirty, setOverrideDirty] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [baseline, setBaseline] = useState<ConfigurationBaseline | null>(null)
  const [latest, setLatest] = useState<ConfigurationBaseline | null>(null)
  const [stale, setStale] = useState<{
    original: ConfigurationBaseline
    latest: ConfigurationBaseline
  } | null>(null)
  const draftRef = useRef<SettingsDraft>(emptySettingsDraft())
  const profileRef = useRef('__none__')
  const overrideDirtyRef = useRef(false)
  const dirtyRef = useRef(false)
  const baselineRef = useRef<ConfigurationBaseline | null>(null)
  const latestRef = useRef<ConfigurationBaseline | null>(null)

  function recomputeDirty() {
    const reference = baselineRef.current
    const profileChanged =
      reference !== null && profileRef.current !== normalizeProfileSelection(reference.profileId)
    const next = overrideDirtyRef.current || profileChanged
    dirtyRef.current = next
    setDirty(next)
  }

  const applyClean = useCallback((snapshot: ConfigurationBaseline) => {
    baselineRef.current = snapshot
    setBaseline(snapshot)
    latestRef.current = snapshot
    setLatest(snapshot)
    const draft = emptySettingsDraft()
    draftRef.current = draft
    setOverrideDraftState(draft)
    overrideDirtyRef.current = false
    setOverrideDirty(false)
    const profile = normalizeProfileSelection(snapshot.profileId)
    profileRef.current = profile
    setProfileDraftState(profile)
    dirtyRef.current = false
    setDirty(false)
    setStale(null)
  }, [])

  useEffect(() => {
    if (!config) return
    const snapshot = snapshotOf(config)
    const previous = latestRef.current
    if (
      previous &&
      previous.machineId === snapshot.machineId &&
      sameConfigurationBaseline(previous, snapshot)
    ) {
      return
    }
    if (!previous || previous.machineId !== snapshot.machineId) {
      applyClean(snapshot)
      return
    }
    latestRef.current = snapshot
    setLatest(snapshot)
    if (!dirtyRef.current) {
      applyClean(snapshot)
      return
    }
    const original = baselineRef.current ?? previous
    setStale({ original, latest: snapshot })
  }, [config, applyClean])

  useEffect(() => {
    if (!dirty) return
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [dirty])

  const conflicts = useMemo(
    () =>
      stale ? computeDraftConflicts(stale.original, stale.latest, overrideDraft, profileDraft) : [],
    [stale, overrideDraft, profileDraft],
  )

  const conflictDetails: DraftConflictDetail[] = useMemo(() => {
    if (!stale) return []
    return conflicts.map((field) => {
      if (field === 'profileId') {
        return {
          field,
          original: normalizeProfileSelection(stale.original.profileId),
          latest: normalizeProfileSelection(stale.latest.profileId),
          draft: profileDraft,
        }
      }
      return {
        field,
        original: patchFieldValue(stale.original.overrides, field) ?? 'Inherited',
        latest: patchFieldValue(stale.latest.overrides, field) ?? 'Inherited',
        draft: draftFieldValue(overrideDraft, field) ?? 'Unchanged',
      }
    })
  }, [stale, conflicts, profileDraft, overrideDraft])

  function updateOverrideDraft(next: SettingsDraft) {
    draftRef.current = next
    setOverrideDraftState(next)
    const nextOverrideDirty = draftTouchedFields(next).length > 0
    overrideDirtyRef.current = nextOverrideDirty
    setOverrideDirty(nextOverrideDirty)
    recomputeDirty()
  }

  function updateProfileDraft(next: string) {
    profileRef.current = next
    setProfileDraftState(next)
    recomputeDirty()
  }

  function discardDraft() {
    const snapshot = latestRef.current
    if (snapshot) {
      applyClean(snapshot)
      return
    }
    const draft = emptySettingsDraft()
    draftRef.current = draft
    setOverrideDraftState(draft)
    overrideDirtyRef.current = false
    setOverrideDirty(false)
    dirtyRef.current = false
    setDirty(false)
    setStale(null)
  }

  /** Explicitly rebase the draft onto the latest observed server state. */
  function reapplyToLatest() {
    const latestSnapshot = latestRef.current
    if (!latestSnapshot) return
    const original = baselineRef.current ?? latestSnapshot
    const currentConflicts = computeDraftConflicts(
      original,
      latestSnapshot,
      draftRef.current,
      profileRef.current,
    )
    const overrideConflicts = currentConflicts.filter((field) => field !== 'profileId')
    let nextDraft = draftRef.current
    if (overrideConflicts.length > 0) {
      nextDraft = dropDraftFields(nextDraft, overrideConflicts)
      draftRef.current = nextDraft
      setOverrideDraftState(nextDraft)
    }
    const nextOverrideDirty = draftTouchedFields(nextDraft).length > 0
    overrideDirtyRef.current = nextOverrideDirty
    setOverrideDirty(nextOverrideDirty)
    const originalProfile = normalizeProfileSelection(original.profileId)
    const latestProfile = normalizeProfileSelection(latestSnapshot.profileId)
    if (currentConflicts.includes('profileId') || profileRef.current === originalProfile) {
      profileRef.current = latestProfile
      setProfileDraftState(latestProfile)
    }
    baselineRef.current = latestSnapshot
    setBaseline(latestSnapshot)
    setStale(null)
    recomputeDirty()
  }

  return {
    overrideDraft,
    updateOverrideDraft,
    profileDraft,
    updateProfileDraft,
    overrideDirty,
    dirty,
    stale,
    conflicts,
    conflictDetails,
    baseline,
    latest,
    discardDraft,
    reapplyToLatest,
  }
}
