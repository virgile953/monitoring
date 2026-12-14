import type { MonitoringConfig, MonitoringConfigPatch } from '@monitoring/protocol'
import type { StateRow } from './mappers.ts'
import { builtinMonitoringConfig, normalizePatch } from './resolver.ts'

export function isSynchronizedStatus(row: StateRow): boolean {
  return (
    row.desiredRevision > 0 &&
    row.appliedRevision === row.desiredRevision &&
    row.appliedGeneration === row.generation &&
    row.appliedDigest === row.desiredDigest &&
    (row.appliedStatus === 'applied' || row.appliedStatus === 'limited')
  )
}

export function allOverrideFields(patch: MonitoringConfigPatch): string[] {
  const fields: string[] = []
  if (patch.enabledCollectors !== undefined) fields.push('enabledCollectors')
  if (patch.monitoredServices !== undefined) fields.push('monitoredServices')
  if (patch.accountingInterfaces !== undefined) fields.push('accountingInterfaces')
  for (const key of Object.keys(patch.intervals ?? {})) fields.push(`intervals.${key}`)
  return fields
}

export function fullPatchFromConfig(config: MonitoringConfig): MonitoringConfigPatch {
  return normalizePatch({
    intervals: { ...config.intervals },
    enabledCollectors: [...config.enabledCollectors],
    monitoredServices: [...config.monitoredServices],
    accountingInterfaces: [...config.accountingInterfaces],
  })
}

export function validResetFields(fields: readonly string[]): string[] {
  const valid: string[] = []
  for (const raw of fields) {
    const field = raw.trim()
    if (
      field === 'intervals' ||
      field === 'enabledCollectors' ||
      field === 'monitoredServices' ||
      field === 'accountingInterfaces'
    ) {
      valid.push(field)
    } else if (field.startsWith('intervals.')) {
      const key = field.slice('intervals.'.length)
      if (
        builtinMonitoringConfig().intervals[key as keyof MonitoringConfig['intervals']] !==
        undefined
      ) {
        valid.push(field)
      }
    }
  }
  return valid
}

export function invalidResetFields(fields: readonly string[]): string[] {
  return fields.filter((field) => !validResetFields([field]).length)
}

export function profileNameValid(name: string): boolean {
  return name.trim().length > 0 && name.trim().length <= 80
}
