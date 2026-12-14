import { describe, expect, test } from 'bun:test'
import {
  type ConfigurationBaseline,
  changedPatchFields,
  computeDraftConflicts,
  draftTouchedFields,
  dropDraftFields,
  patchFieldValue,
  type SettingsDraft,
  sameConfigurationBaseline,
} from '../apps/web/src/features/agent-configuration/draft-utils.ts'

function baseline(overrides: ConfigurationBaseline['overrides']): ConfigurationBaseline {
  return {
    machineId: 'machine-1',
    version: 3,
    profileId: 'profile-a',
    profileName: 'Standard',
    overrides,
    resolvedConfig: { intervals: { cpu: 5000 } },
    desiredRevision: 2,
    desiredDigest: 'a'.repeat(64),
    generation: 'generation-1',
  }
}

describe('configuration draft conflict utilities', () => {
  test('detects only server-changed fields that overlap the dirty draft', () => {
    const original = baseline({ intervals: { cpu: 10000 }, monitoredServices: ['ssh.service'] })
    const latest = baseline({ intervals: { cpu: 12000 }, monitoredServices: ['ssh.service'] })
    const draft: SettingsDraft = { settings: { intervals: { cpu: 15000 } }, resetFields: [] }
    expect(changedPatchFields(original.overrides, latest.overrides)).toEqual(['intervals.cpu'])
    expect(computeDraftConflicts(original, latest, draft, 'profile-a')).toEqual(['intervals.cpu'])

    const nonConflicting: SettingsDraft = {
      settings: { monitoredServices: ['nginx.service'] },
      resetFields: [],
    }
    expect(computeDraftConflicts(original, latest, nonConflicting, 'profile-a')).toEqual([])
    expect(draftTouchedFields(nonConflicting)).toEqual(['monitoredServices'])
  })

  test('explicit empty arrays and resets are distinct draft changes', () => {
    const field = 'enabledCollectors'
    const before = { enabledCollectors: ['cpu', 'memory'] }
    const after = { enabledCollectors: [] }
    expect(changedPatchFields(before, after)).toEqual([field])
    expect(
      computeDraftConflicts(
        baseline(before),
        baseline(after),
        { settings: {}, resetFields: [field] },
        'profile-a',
      ),
    ).toEqual([field])
  })

  test('profile selection conflicts only when both draft and server changed it', () => {
    const original = baseline({})
    const latest = { ...baseline({}), profileId: 'profile-b' }
    const changedDraft = { settings: {}, resetFields: [] }
    expect(computeDraftConflicts(original, latest, changedDraft, 'profile-a')).toEqual([])
    expect(computeDraftConflicts(original, latest, changedDraft, 'profile-c')).toEqual([
      'profileId',
    ])
    expect(computeDraftConflicts(original, { ...original }, changedDraft, 'profile-a')).toEqual([])
  })

  test('reapply drops only conflicting fields and preserves unrelated edits', () => {
    const draft: SettingsDraft = {
      settings: {
        intervals: { cpu: 15000, memory: 9000 },
        monitoredServices: ['nginx.service'],
      },
      resetFields: ['intervals.memory'],
    }
    const next = dropDraftFields(draft, ['intervals.cpu', 'intervals.memory'])
    expect(patchFieldValue(next.settings, 'intervals.cpu')).toBeUndefined()
    expect(patchFieldValue(next.settings, 'intervals.memory')).toBeUndefined()
    expect(next.settings.intervals).toBeUndefined()
    expect(next.settings.monitoredServices).toEqual(['nginx.service'])
    expect(next.resetFields).toEqual([])
  })

  test('baseline equality ignores delivery metadata but catches config and version changes', () => {
    const left = baseline({ intervals: { cpu: 10000 } })
    const same = { ...baseline({ intervals: { cpu: 10000 } }) }
    expect(sameConfigurationBaseline(left, same)).toBe(true)
    expect(sameConfigurationBaseline(left, { ...same, version: 4 })).toBe(false)
    expect(sameConfigurationBaseline(left, { ...same, profileId: 'other' })).toBe(false)
    expect(
      sameConfigurationBaseline(left, { ...same, overrides: { intervals: { cpu: 11000 } } }),
    ).toBe(false)
    expect(
      sameConfigurationBaseline(left, { ...same, resolvedConfig: { intervals: { cpu: 6000 } } }),
    ).toBe(false)
  })
})
