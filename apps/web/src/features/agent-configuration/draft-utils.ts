import type { MonitoringConfigPatch } from '@monitoring/protocol'

export interface SettingsDraft {
  settings: MonitoringConfigPatch
  resetFields: string[]
}

export interface ConfigurationBaseline {
  machineId: string
  version: number
  profileId: string | null
  profileName: string | null
  overrides: MonitoringConfigPatch
  resolvedConfig: unknown
  desiredRevision: number
  desiredDigest: string | null
  generation: string
}

export function emptySettingsDraft(): SettingsDraft {
  return { settings: {}, resetFields: [] }
}

function clonePatch(patch: MonitoringConfigPatch): MonitoringConfigPatch {
  const next: MonitoringConfigPatch = {}
  if (patch.intervals) next.intervals = { ...patch.intervals }
  if (patch.enabledCollectors !== undefined)
    next.enabledCollectors = [
      ...patch.enabledCollectors,
    ] as MonitoringConfigPatch['enabledCollectors']
  if (patch.monitoredServices !== undefined) next.monitoredServices = [...patch.monitoredServices]
  if (patch.accountingInterfaces !== undefined)
    next.accountingInterfaces = [...patch.accountingInterfaces]
  return next
}

export function cloneSettingsDraft(draft: SettingsDraft): SettingsDraft {
  return { settings: clonePatch(draft.settings), resetFields: [...draft.resetFields] }
}

export function patchFieldNames(patch: MonitoringConfigPatch): string[] {
  const fields: string[] = []
  if (patch.enabledCollectors !== undefined) fields.push('enabledCollectors')
  if (patch.monitoredServices !== undefined) fields.push('monitoredServices')
  if (patch.accountingInterfaces !== undefined) fields.push('accountingInterfaces')
  for (const key of Object.keys(patch.intervals ?? {}).sort()) fields.push(`intervals.${key}`)
  return fields
}

export function draftTouchedFields(draft: SettingsDraft): string[] {
  const fields = new Set<string>(patchFieldNames(draft.settings))
  for (const field of draft.resetFields) fields.add(field)
  return [...fields].sort()
}

export function patchFieldValue(patch: MonitoringConfigPatch, field: string): unknown {
  if (field === 'enabledCollectors') return patch.enabledCollectors
  if (field === 'monitoredServices') return patch.monitoredServices
  if (field === 'accountingInterfaces') return patch.accountingInterfaces
  if (field.startsWith('intervals.')) {
    const key = field.slice('intervals.'.length)
    return (patch.intervals as Record<string, number> | undefined)?.[key]
  }
  return undefined
}

export function draftFieldValue(draft: SettingsDraft, field: string): unknown {
  if (draft.resetFields.includes(field)) return { reset: true }
  return patchFieldValue(draft.settings, field)
}

function serializeValue(value: unknown): string {
  if (Array.isArray(value)) return JSON.stringify(value)
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) sorted[key] = record[key]
    return JSON.stringify(sorted)
  }
  return JSON.stringify(value)
}

/** Field names whose explicit values differ between two persisted patches. */
export function changedPatchFields(
  before: MonitoringConfigPatch,
  after: MonitoringConfigPatch,
): string[] {
  const fields = new Set([...patchFieldNames(before), ...patchFieldNames(after)])
  const changed: string[] = []
  for (const field of fields) {
    if (
      serializeValue(patchFieldValue(before, field)) !==
      serializeValue(patchFieldValue(after, field))
    ) {
      changed.push(field)
    }
  }
  return changed.sort()
}

export function normalizeProfileSelection(profileId: string | null): string {
  return profileId ?? '__none__'
}

export function computeDraftConflicts(
  original: ConfigurationBaseline,
  latest: ConfigurationBaseline,
  draft: SettingsDraft,
  profileDraft: string,
): string[] {
  const serverChanged = changedPatchFields(original.overrides, latest.overrides)
  const touched = new Set(draftTouchedFields(draft))
  const conflicts = serverChanged.filter((field) => touched.has(field))
  const originalProfile = normalizeProfileSelection(original.profileId)
  const latestProfile = normalizeProfileSelection(latest.profileId)
  if (profileDraft !== originalProfile && latestProfile !== originalProfile) {
    conflicts.push('profileId')
  }
  return conflicts
}

/** Remove selected fields from a draft so the latest server values apply to them. */
export function dropDraftFields(draft: SettingsDraft, fields: readonly string[]): SettingsDraft {
  const next = cloneSettingsDraft(draft)
  for (const field of fields) {
    if (
      field === 'enabledCollectors' ||
      field === 'monitoredServices' ||
      field === 'accountingInterfaces'
    ) {
      delete next.settings[field]
    } else if (field === 'intervals') {
      delete next.settings.intervals
    } else if (field.startsWith('intervals.')) {
      const key = field.slice('intervals.'.length)
      if (next.settings.intervals) {
        delete (next.settings.intervals as Record<string, number>)[key]
        if (Object.keys(next.settings.intervals).length === 0) delete next.settings.intervals
      }
    }
    next.resetFields = next.resetFields.filter((item) => item !== field)
  }
  return next
}

export function sameConfigurationBaseline(
  left: ConfigurationBaseline,
  right: ConfigurationBaseline,
): boolean {
  return (
    left.machineId === right.machineId &&
    left.version === right.version &&
    left.profileId === right.profileId &&
    left.profileName === right.profileName &&
    left.desiredRevision === right.desiredRevision &&
    left.desiredDigest === right.desiredDigest &&
    left.generation === right.generation &&
    serializeValue(left.overrides) === serializeValue(right.overrides) &&
    serializeValue(left.resolvedConfig) === serializeValue(right.resolvedConfig)
  )
}
