import type { Database } from 'bun:sqlite'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '@monitoring/database'
import {
  agentConfigurationDefaults,
  agentConfigurationMachines,
  agentConfigurationProfiles,
  agentConfigurationRevisions,
  machines,
} from '@monitoring/database'
import type {
  AgentConfigurationDefaultsDTO,
  AgentConfigurationPreviewDTO,
  AgentConfigurationProfileDTO,
  AgentConfigurationRevisionDTO,
  AgentConfigurationRevisionsDTO,
  BulkConfigurationAction,
  BulkConfigurationApplyDTO,
  BulkConfigurationPreviewDTO,
  ConfigOrigin,
  MachineConfigurationPreviewDTO,
  MonitoringConfig,
  MonitoringConfigPatch,
  MonitoringValidationIssue,
  ProfileDeletionImpactDTO,
} from '@monitoring/protocol'
import { MONITORING_CONFIG_SCHEMA_VERSION, validateMonitoringConfig } from '@monitoring/protocol'
import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm'
import type { AppConfig } from '../../config.ts'
import type { EventBus } from '../../events.ts'
import type { Logger } from '../../logger.ts'
import {
  AgentConfigurationError,
  conflict,
  effectiveAvailabilityWindows,
  previewFingerprint,
} from './common.ts'
import { AgentConfigurationDelivery } from './delivery.ts'
import {
  buildMachineConfigurationDto,
  buildOverview,
  catalogDto,
  defaultsDto,
  ensureDefaultsRow,
  getDefaultsRow,
  isMachineOnline,
  type MachineRow,
  type ProfileRow,
  parseStoredConfig,
  profileDto,
  type RevisionRow,
  revisionDto,
  type StateRow,
  supportsManagedConfig,
} from './mappers.ts'
import { PreviewRegistry, type PreviewScope } from './previews.ts'
import {
  builtinMonitoringConfig,
  configDigest,
  diffMonitoringConfigs,
  localSnapshotDigest,
  mergePatches,
  normalizePatch,
  patchFingerprintValue,
  patchIsEmpty,
  resetPatchFields,
  resolveMonitoringConfig,
  validateConfigPatch,
} from './resolver.ts'

export interface ActorContext {
  id: string
  ip?: string | null
  type?: 'user' | 'system'
}

export interface MachineProposalInput {
  mode?: 'local' | 'managed'
  profileId?: string | null
  overrides?: MonitoringConfigPatch
  resetOverrides?: string[]
  rollbackToRevision?: number
  expectedVersion?: number
  previewFingerprint?: string
  reason?: string
}

export interface GlobalUpdateInput {
  settings?: MonitoringConfigPatch
  resetFields?: string[]
  expectedVersion: number
  previewFingerprint?: string
  reason?: string
}

export interface ProfileUpdateInput {
  name?: string
  description?: string
  settings?: MonitoringConfigPatch
  resetFields?: string[]
  expectedVersion?: number
  previewFingerprint?: string
  reason?: string
}

interface MachinePlan {
  machine: MachineRow
  row: StateRow
  proposedMode: 'local' | 'managed'
  proposedProfileId: string | null
  proposedProfileName: string | null
  proposedOverrides: MonitoringConfigPatch
  proposedConfig: MonitoringConfig | null
  proposedDigest: string | null
  revisionNeeded: boolean
  newRevision: number | null
  metadataChanged: boolean
  willMutate: boolean
  validationIssues: MonitoringValidationIssue[]
  warnings: string[]
  preview: MachineConfigurationPreviewDTO
  fingerprint: string
  supports: boolean
  online: boolean
  rollbackTarget: RevisionRow | null
  source: string
  action: string
  reason: string | null
}

interface LayerDraft {
  globalSettings: MonitoringConfigPatch
  profileDraft?: { profileId: string; settings: MonitoringConfigPatch } | null
}

function isSynchronizedStatus(row: StateRow): boolean {
  return (
    row.desiredRevision > 0 &&
    row.appliedRevision === row.desiredRevision &&
    row.appliedGeneration === row.generation &&
    row.appliedDigest === row.desiredDigest &&
    (row.appliedStatus === 'applied' || row.appliedStatus === 'limited')
  )
}

function allOverrideFields(patch: MonitoringConfigPatch): string[] {
  const fields: string[] = []
  if (patch.enabledCollectors !== undefined) fields.push('enabledCollectors')
  if (patch.monitoredServices !== undefined) fields.push('monitoredServices')
  if (patch.accountingInterfaces !== undefined) fields.push('accountingInterfaces')
  for (const key of Object.keys(patch.intervals ?? {})) fields.push(`intervals.${key}`)
  return fields
}

function fullPatchFromConfig(config: MonitoringConfig): MonitoringConfigPatch {
  return normalizePatch({
    intervals: { ...config.intervals },
    enabledCollectors: [...config.enabledCollectors],
    monitoredServices: [...config.monitoredServices],
    accountingInterfaces: [...config.accountingInterfaces],
  })
}

function validResetFields(fields: readonly string[]): string[] {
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

function invalidResetFields(fields: readonly string[]): string[] {
  return fields.filter((field) => !validResetFields([field]).length)
}

function profileNameValid(name: string): boolean {
  return name.trim().length > 0 && name.trim().length <= 80
}

export class AgentConfigurationService {
  readonly delivery: AgentConfigurationDelivery
  readonly previews: PreviewRegistry
  private pruneTimer: ReturnType<typeof setInterval> | null = null

  constructor(
    private readonly db: AppDatabase,
    private readonly sqlite: Database,
    config: AppConfig,
    private readonly machinesService: { getRow(id: string): MachineRow | null },
    private readonly bus: EventBus,
    logger: Logger,
    previews: PreviewRegistry = new PreviewRegistry(),
  ) {
    this.previews = previews
    this.delivery = new AgentConfigurationDelivery(
      db,
      config,
      machinesService as never,
      bus,
      logger,
    )
  }

  start(now = Date.now()): void {
    this.delivery.start(now)
    try {
      this.pruneRevisions()
    } catch {
      // Best-effort startup maintenance; scheduled pruning follows below.
    }
    if (!this.pruneTimer) {
      this.pruneTimer = setInterval(() => {
        try {
          this.pruneRevisions()
        } catch {
          // Non-fatal maintenance.
        }
      }, 3_600_000)
      this.pruneTimer.unref?.()
    }
  }

  stop(): void {
    if (this.pruneTimer) clearInterval(this.pruneTimer)
    this.pruneTimer = null
    this.delivery.stop()
  }

  setPublisher(publisher: Parameters<AgentConfigurationDelivery['setPublisher']>[0]): void {
    this.delivery.setPublisher(publisher)
  }

  private emitChange(
    machineId: string,
    change:
      | 'desired'
      | 'applied'
      | 'limited'
      | 'rejected'
      | 'reverted'
      | 'capability'
      | 'local'
      | 'retrying'
      | 'out-of-sync'
      | 'delivered',
    status: string,
    revision: number,
  ): void {
    this.bus.emit('agent.configuration.changed', {
      machineId,
      change,
      status,
      revision,
    })
    this.bus.emit('agent.configuration.summary.changed', { machineId })
  }

  private requireExpectedVersion(
    expected: number | undefined,
    current: number,
    message: string,
  ): void {
    if (expected === undefined) {
      conflict(
        'version_required',
        'An expectedVersion is required for this change. Reload the latest state and try again.',
        { currentVersion: current },
      )
    }
    if (expected !== current) {
      conflict('version_conflict', message, { currentVersion: current, expectedVersion: expected })
    }
  }

  private issuePreview(fingerprint: string, scope: PreviewScope) {
    return this.previews.issue(fingerprint, scope)
  }

  private verifyPreviewIssued(
    fingerprint: string | undefined,
    expectedFingerprint: string,
    scope: PreviewScope,
    options: { required?: boolean } = {},
  ): void {
    if (!fingerprint) {
      if (options.required) {
        conflict('preview_required', 'Generate and review a preview before applying this change.', {
          currentFingerprint: expectedFingerprint,
        })
      }
      return
    }
    if (fingerprint !== expectedFingerprint) {
      conflict(
        'stale_preview',
        'The configuration changed since this preview was generated. Refresh the preview and review your changes.',
        { currentFingerprint: expectedFingerprint },
      )
    }
    const { machineId, profileId, machineIds } = scope
    const verdict = this.previews.verify(fingerprint, {
      ...(machineId !== undefined ? { machineId } : {}),
      ...(profileId !== undefined ? { profileId } : {}),
      ...(machineIds !== undefined ? { machineIds } : {}),
    })
    if (verdict.verdict === 'missing' || verdict.verdict === 'expired') {
      conflict(
        'preview_expired',
        'This preview has expired or is no longer valid. Generate a new preview and review the changes.',
        { currentFingerprint: expectedFingerprint },
      )
    }
    if (verdict.verdict === 'scope_mismatch') {
      conflict(
        'stale_preview',
        'The configuration changed since this preview was generated. Refresh the preview and review your changes.',
        { currentFingerprint: expectedFingerprint },
      )
    }
  }

  private requireMachine(machineId: string): MachineRow {
    const machine = this.db.select().from(machines).where(eq(machines.id, machineId)).get()
    if (!machine) {
      throw new AgentConfigurationError(404, 'machine_not_found', 'Machine not found')
    }
    return machine
  }

  private rawState(machineId: string): StateRow | undefined {
    return this.db
      .select()
      .from(agentConfigurationMachines)
      .where(eq(agentConfigurationMachines.machineId, machineId))
      .get()
  }

  ensureState(machineId: string, now = Date.now()): StateRow {
    this.requireMachine(machineId)
    const existing = this.rawState(machineId)
    if (existing) return existing
    this.db
      .insert(agentConfigurationMachines)
      .values({
        machineId,
        mode: 'local',
        profileId: null,
        overrides: {},
        version: 1,
        generation: randomUUID(),
        desiredRevision: 0,
        desiredDigest: null,
        desiredConfig: null,
        deliveryStatus: 'local',
        retryCount: 0,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .run()
    const created = this.rawState(machineId)
    if (!created) throw new AgentConfigurationError(404, 'machine_not_found', 'Machine not found')
    return created
  }

  private getGlobalSettings(): MonitoringConfigPatch {
    return (getDefaultsRow(this.db)?.settings ?? {}) as MonitoringConfigPatch
  }

  private getProfileRow(profileId: string | null | undefined): ProfileRow | undefined {
    if (!profileId) return undefined
    return this.db
      .select()
      .from(agentConfigurationProfiles)
      .where(eq(agentConfigurationProfiles.id, profileId))
      .get()
  }

  private layerContext(row: StateRow, profileSettings?: MonitoringConfigPatch) {
    const defaults = getDefaultsRow(this.db)
    const profile = this.getProfileRow(row.profileId)
    const global = (defaults?.settings ?? {}) as MonitoringConfigPatch
    const profilePatch =
      profileSettings !== undefined
        ? profileSettings
        : ((profile?.settings ?? null) as MonitoringConfigPatch | null)
    return {
      global,
      profilePatch,
      profile: profile ?? null,
      overrides: row.overrides as MonitoringConfigPatch,
      resolved: resolveMonitoringConfig({
        global,
        profile: profilePatch,
        machine: row.overrides as MonitoringConfigPatch,
      }),
      globalVersion: defaults?.version ?? 1,
      profileVersion: profile?.version ?? null,
    }
  }

  private buildPreviewDto(input: {
    machine: MachineRow
    row: StateRow
    proposedMode: 'local' | 'managed'
    proposedProfileId: string | null
    proposedProfileName: string | null
    proposedOverrides: MonitoringConfigPatch
    proposedConfig: MonitoringConfig | null
    proposedDigest: string | null
    resolved: { config: MonitoringConfig; origins: Record<string, ConfigOrigin> } | null
    changes: Array<{ field: string; before: unknown; after: unknown }>
    changed: boolean
    origins: Record<string, ConfigOrigin>
    validationIssues: MonitoringValidationIssue[]
    warnings: string[]
    supports: boolean
    online: boolean
    expectedDelivery: MachineConfigurationPreviewDTO['expectedDelivery']
    expectedRevision: number | null
    generation: string
    digest: string | null
    expectedVersion: number
    currentConfig: MonitoringConfig | null
    currentStatus: StateRow['deliveryStatus']
  }): MachineConfigurationPreviewDTO {
    const machine = input.machine
    const row = input.row
    return {
      machineId: machine.id,
      machineName: machine.displayName,
      currentOwnership: row.mode as 'local' | 'managed',
      proposedOwnership: input.proposedMode,
      ownershipChange:
        row.mode !== input.proposedMode
          ? { from: row.mode as 'local' | 'managed', to: input.proposedMode }
          : null,
      currentProfileId: row.profileId,
      proposedProfileId: input.proposedProfileId,
      proposedProfileName:
        input.proposedProfileName ??
        (input.proposedProfileId
          ? (this.getProfileRow(input.proposedProfileId)?.name ?? null)
          : null),
      currentOverrides: row.overrides as MonitoringConfigPatch,
      proposedOverrides: input.proposedOverrides,
      currentConfig: input.currentConfig,
      proposedConfig: input.proposedConfig,
      changes: input.changes,
      changed: input.changed,
      origins: input.origins,
      validationIssues: input.validationIssues,
      warnings: input.warnings,
      supportsManagement: input.supports,
      online: input.online,
      unsupported: !input.supports,
      locallyRestricted: ((row.appliedLimitations ?? []) as unknown[]).length > 0,
      expectedDelivery: input.expectedDelivery,
      expectedRevision: input.expectedRevision,
      generation: input.generation,
      digest: input.digest,
      expectedVersion: input.expectedVersion,
      currentStatus: input.currentStatus as never,
    }
  }

  private planMachine(
    machineId: string,
    input: MachineProposalInput,
    options: {
      forceRevision?: boolean
      source?: string
      action?: string
      layerDraft?: LayerDraft
    } = {},
  ): MachinePlan {
    const machine = this.requireMachine(machineId)
    const row = this.ensureState(machineId)
    const supports = supportsManagedConfig(machine)
    const online = isMachineOnline(machine)
    const validationIssues: MonitoringValidationIssue[] = []
    const warnings: string[] = []
    const rollbackTarget =
      input.rollbackToRevision !== undefined
        ? (this.db
            .select()
            .from(agentConfigurationRevisions)
            .where(
              and(
                eq(agentConfigurationRevisions.machineId, machineId),
                eq(agentConfigurationRevisions.revision, input.rollbackToRevision),
              ),
            )
            .get() ?? null)
        : null
    if (input.rollbackToRevision !== undefined && !rollbackTarget) {
      throw new AgentConfigurationError(
        404,
        'revision_not_found',
        'Configuration revision not found',
      )
    }

    const current = this.layerContext(row)
    const currentConfig =
      row.mode === 'managed'
        ? (parseStoredConfig(row.desiredConfig) ?? current.resolved.config)
        : parseStoredConfig(row.appliedConfig)

    let proposedMode: 'local' | 'managed' = input.mode ?? (row.mode as 'local' | 'managed')
    let proposedProfileId: string | null = row.profileId
    let proposedOverrides: MonitoringConfigPatch = normalizePatch(
      row.overrides as MonitoringConfigPatch,
    )
    let proposedConfig: MonitoringConfig | null = null
    let proposedResolved = current.resolved
    let proposedOrigins: Record<string, ConfigOrigin> = current.resolved.origins

    if (rollbackTarget) {
      if (rollbackTarget.mode === 'local') {
        proposedMode = 'local'
        proposedProfileId = null
        proposedOverrides = {}
        proposedConfig = null
        proposedResolved = current.resolved
        proposedOrigins = {}
      } else {
        const historical = parseStoredConfig(rollbackTarget.effectiveConfig)
        if (!historical) {
          validationIssues.push({
            field: 'rollbackToRevision',
            code: 'invalid_configuration',
            message: 'The historical revision does not contain a valid managed configuration',
          })
        } else {
          proposedMode = 'managed'
          const targetProfile = this.getProfileRow(rollbackTarget.profileId)
          proposedProfileId = targetProfile ? rollbackTarget.profileId : null
          proposedOverrides = fullPatchFromConfig(historical)
          proposedConfig = historical
          proposedResolved = { config: historical, origins: {} }
          proposedOrigins = {}
          const checked = validateMonitoringConfig(historical)
          if (!checked.ok) {
            for (const issue of checked.issues) validationIssues.push(issue)
          }
        }
      }
    } else if (proposedMode === 'local') {
      if (
        input.mode === undefined &&
        (input.profileId !== undefined ||
          (input.overrides && !patchIsEmpty(input.overrides)) ||
          (input.resetOverrides?.length ?? 0) > 0)
      ) {
        validationIssues.push({
          field: 'mode',
          code: 'local_ownership',
          message: 'Centralized profiles and overrides require managed mode',
        })
      }
      if (input.profileId !== undefined && input.profileId !== null) {
        validationIssues.push({
          field: 'profileId',
          code: 'local_ownership',
          message: 'Profiles cannot be assigned while the machine is locally configured',
        })
      }
      if (input.mode === 'local' && input.overrides && !patchIsEmpty(input.overrides)) {
        validationIssues.push({
          field: 'overrides',
          code: 'local_ownership',
          message: 'Overrides cannot be set while the machine is locally configured',
        })
      }
      proposedMode = 'local'
      proposedProfileId = null
      proposedOverrides = {}
      proposedConfig = null
      proposedResolved = current.resolved
      proposedOrigins = {}
    } else {
      let patch = normalizePatch(
        row.mode === 'managed' ? (row.overrides as MonitoringConfigPatch) : {},
      )
      if (input.overrides !== undefined) {
        const checked = validateConfigPatch(input.overrides)
        if (!checked.ok || !checked.patch) {
          validationIssues.push(...checked.issues)
        } else {
          patch = mergePatches(patch, checked.patch)
        }
      }
      if (input.resetOverrides && input.resetOverrides.length > 0) {
        const invalid = invalidResetFields(input.resetOverrides)
        for (const field of invalid) {
          validationIssues.push({
            field,
            code: 'unknown-setting',
            message: `Unknown override field "${field}"`,
          })
        }
        patch = resetPatchFields(patch, validResetFields(input.resetOverrides))
      }
      proposedProfileId =
        input.profileId !== undefined
          ? input.profileId
          : row.mode === 'managed'
            ? row.profileId
            : null
      const proposedProfile = proposedProfileId ? this.getProfileRow(proposedProfileId) : undefined
      if (proposedProfileId && !proposedProfile) {
        validationIssues.push({
          field: 'profileId',
          code: 'invalid_profile',
          message: 'The selected profile does not exist',
        })
      }
      const globalSettings = options.layerDraft?.globalSettings ?? current.global
      const draftProfileSettings =
        options.layerDraft?.profileDraft &&
        options.layerDraft.profileDraft.profileId === proposedProfileId
          ? options.layerDraft.profileDraft.settings
          : undefined
      const profilePatch =
        draftProfileSettings !== undefined
          ? draftProfileSettings
          : ((proposedProfile?.settings ?? null) as MonitoringConfigPatch | null)
      const resolved = resolveMonitoringConfig({
        global: globalSettings,
        profile: profilePatch,
        machine: patch,
      })
      proposedOverrides = patch
      proposedConfig = resolved.config
      proposedResolved = resolved
      proposedOrigins = resolved.origins
      const checked = validateMonitoringConfig(proposedConfig)
      if (!checked.ok) validationIssues.push(...checked.issues)
      if (row.reportedSupportedCollectors) {
        const supported = new Set(row.reportedSupportedCollectors)
        const missing = proposedConfig.enabledCollectors.filter((id) => !supported.has(id))
        if (missing.length > 0) {
          validationIssues.push({
            field: 'enabledCollectors',
            code: 'unsupported_collector',
            message: `This agent does not support collector(s): ${missing.join(', ')}`,
          })
        }
      }
    }

    const proposedDigest =
      proposedMode === 'managed' && proposedConfig
        ? configDigest('managed', proposedConfig)
        : localSnapshotDigest()

    let revisionNeeded: boolean
    if (options.forceRevision) revisionNeeded = true
    else if (proposedMode === 'managed') {
      revisionNeeded =
        row.mode !== 'managed' ||
        row.desiredRevision < 1 ||
        row.desiredDigest !== proposedDigest ||
        !row.desiredConfig
    } else {
      revisionNeeded = row.mode !== 'local'
    }
    if (validationIssues.length > 0) revisionNeeded = false

    let changes: Array<{ field: string; before: unknown; after: unknown }> = []
    if (proposedMode === 'managed' && proposedConfig) {
      if (currentConfig) changes = diffMonitoringConfigs(currentConfig, proposedConfig)
      else if (row.mode === 'managed')
        changes = diffMonitoringConfigs(current.resolved.config, proposedConfig)
    } else if (row.mode === 'managed') {
      changes = [{ field: 'ownership', before: 'managed', after: 'local' }]
    }

    const metadataChanged =
      proposedMode !== row.mode ||
      proposedProfileId !== row.profileId ||
      JSON.stringify(proposedOverrides) !== JSON.stringify(row.overrides)
    const willMutate = revisionNeeded || metadataChanged
    const newRevision = revisionNeeded ? row.desiredRevision + 1 : null
    const expectedRevision = revisionNeeded
      ? newRevision
      : row.desiredRevision > 0
        ? row.desiredRevision
        : null
    const digest = revisionNeeded
      ? proposedMode === 'managed'
        ? proposedDigest
        : localSnapshotDigest()
      : row.desiredDigest

    if (!supports) {
      warnings.push(
        'This agent does not advertise monitoring_config.v1. Centralized configuration will not be delivered until the agent is upgraded.',
      )
    }
    if (!online) {
      warnings.push(
        'The agent is offline. The latest configuration will be delivered when it reconnects.',
      )
    }
    if (row.appliedLimitations && (row.appliedLimitations as unknown[]).length > 0) {
      warnings.push(
        'The agent reported local restrictions. It may apply a limited version of the requested configuration.',
      )
    }
    if (proposedMode === 'local' && row.mode === 'managed') {
      warnings.push(
        'The agent will restore its original local configuration values when it applies the removal snapshot.',
      )
    }
    const heartbeatMs =
      proposedConfig?.intervals.heartbeat ?? current.resolved.config.intervals.heartbeat ?? 10_000
    const windows = effectiveAvailabilityWindows(
      machine.unreachableAfterSeconds,
      machine.offlineAfterSeconds,
      heartbeatMs,
    )
    if (
      windows.unreachableSeconds > machine.unreachableAfterSeconds ||
      windows.offlineSeconds > machine.offlineAfterSeconds
    ) {
      warnings.push(
        `Availability thresholds will be extended to ${windows.unreachableSeconds}s unreachable / ${windows.offlineSeconds}s offline so a ${heartbeatMs}ms heartbeat cannot falsely mark the agent offline.`,
      )
    }

    let expectedDelivery: MachineConfigurationPreviewDTO['expectedDelivery']
    if (validationIssues.length > 0) {
      expectedDelivery = row.deliveryStatus as never
    } else if (!revisionNeeded) {
      if (!supports) expectedDelivery = 'unsupported'
      else if (proposedMode === 'managed' && isSynchronizedStatus(row)) {
        expectedDelivery = row.appliedStatus === 'limited' ? 'limited' : 'synchronized'
      } else expectedDelivery = row.deliveryStatus as never
    } else if (!supports) {
      expectedDelivery = 'unsupported'
    } else if (!online) {
      expectedDelivery = 'pending-reconnect'
    } else {
      expectedDelivery = 'awaiting-ack'
    }

    const preview = this.buildPreviewDto({
      machine,
      row,
      proposedMode,
      proposedProfileId,
      proposedProfileName: this.getProfileRow(proposedProfileId)?.name ?? null,
      proposedOverrides,
      proposedConfig,
      proposedDigest,
      resolved: proposedResolved,
      changes,
      changed: revisionNeeded,
      origins: proposedMode === 'managed' ? proposedOrigins : {},
      validationIssues,
      warnings,
      supports,
      online,
      expectedDelivery,
      expectedRevision,
      generation: row.generation,
      digest,
      expectedVersion: row.version,
      currentConfig,
      currentStatus: row.deliveryStatus as never,
    })

    const fingerprint = previewFingerprint({
      kind: rollbackTarget ? 'rollback' : 'machine',
      machineId,
      version: row.version,
      generation: row.generation,
      desiredRevision: row.desiredRevision,
      desiredDigest: row.desiredDigest,
      globalVersion: current.globalVersion,
      currentProfileVersion: current.profileVersion,
      proposedProfileVersion: proposedProfileId
        ? (this.getProfileRow(proposedProfileId)?.version ?? null)
        : null,
      proposedMode,
      proposedProfileId,
      proposedOverrides: patchFingerprintValue(proposedOverrides),
      proposedDigest,
      revisionNeeded,
      supports,
      online,
      rollbackToRevision: input.rollbackToRevision ?? null,
      forceRevision: Boolean(options.forceRevision),
      globalSettingsFingerprint: options.layerDraft
        ? patchFingerprintValue(options.layerDraft.globalSettings)
        : null,
      profileDraft: options.layerDraft?.profileDraft
        ? {
            profileId: options.layerDraft.profileDraft.profileId,
            settings: patchFingerprintValue(options.layerDraft.profileDraft.settings),
          }
        : null,
    })

    const source = options.source ?? (rollbackTarget ? 'rollback' : 'machine')
    const action =
      options.action ??
      (rollbackTarget
        ? 'rollback'
        : proposedMode === 'local' && row.mode === 'managed'
          ? 'local'
          : proposedMode === 'managed' && row.mode === 'local'
            ? 'centralize'
            : proposedProfileId !== row.profileId
              ? 'assign-profile'
              : 'update-overrides')

    return {
      machine,
      row,
      proposedMode,
      proposedProfileId,
      proposedProfileName: this.getProfileRow(proposedProfileId)?.name ?? null,
      proposedOverrides,
      proposedConfig,
      proposedDigest,
      revisionNeeded,
      newRevision,
      metadataChanged,
      willMutate,
      validationIssues,
      warnings,
      preview,
      fingerprint,
      supports,
      online,
      rollbackTarget,
      source,
      action,
      reason: input.reason?.trim() || null,
    }
  }

  private ensurePlanAllowed(plan: MachinePlan, input: MachineProposalInput): void {
    this.requireExpectedVersion(
      input.expectedVersion,
      plan.row.version,
      'The configuration was changed by another request. Refresh and review your changes.',
    )
    if (plan.validationIssues.length > 0) {
      const first = plan.validationIssues[0]!
      throw new AgentConfigurationError(422, first.code, first.message, {
        issues: plan.validationIssues,
      })
    }
    const requiresPreview =
      plan.proposedMode !== plan.row.mode ||
      plan.rollbackTarget !== null ||
      input.rollbackToRevision !== undefined
    if (requiresPreview && !input.previewFingerprint) {
      conflict('preview_required', 'Preview this ownership or rollback change before applying it.')
    }
    if (input.previewFingerprint) {
      this.verifyPreviewIssued(input.previewFingerprint, plan.fingerprint, {
        kind: 'machine',
        machineId: plan.machine.id,
      })
    }
  }

  private applyPlanInTransaction(
    plan: MachinePlan,
    actor: ActorContext,
    options: {
      source?: string
      action?: string
      reason?: string | null
      expectedVersion?: number
    } = {},
  ): { revision: number | null; changed: boolean; status: string } {
    const now = Date.now()
    let remotePublished = false
    const result = this.sqlite.transaction(() => {
      const fresh = this.rawState(plan.machine.id)
      if (!fresh) throw new AgentConfigurationError(404, 'machine_not_found', 'Machine not found')
      if (options.expectedVersion !== undefined && fresh.version !== options.expectedVersion) {
        conflict(
          'version_conflict',
          'The configuration was changed by another request. Refresh and review your changes.',
          {
            currentVersion: fresh.version,
          },
        )
      }
      if (!plan.willMutate) {
        return { revision: null, changed: false, status: fresh.deliveryStatus }
      }
      const values: Partial<typeof agentConfigurationMachines.$inferInsert> = {
        mode: plan.proposedMode,
        profileId: plan.proposedProfileId,
        overrides: plan.proposedOverrides,
        version: fresh.version + 1,
        updatedAt: now,
        updatedBy: actor.id,
      }
      let revision: number | null = null
      if (plan.revisionNeeded && plan.newRevision !== null && plan.proposedDigest !== null) {
        revision = plan.newRevision
        values.desiredRevision = revision
        values.desiredDigest = plan.proposedDigest
        values.desiredConfig = plan.proposedMode === 'managed' ? plan.proposedConfig : null
        values.deliveryStatus = plan.supports ? 'pending' : 'unsupported'
        values.retryCount = 0
        values.nextRetryAt = null
        values.lastFailureCode = null
        values.lastFailureRevision = null
        values.lastFailureAt = null
        this.db
          .insert(agentConfigurationRevisions)
          .values({
            machineId: plan.machine.id,
            revision,
            generation: fresh.generation,
            mode: plan.proposedMode,
            digest: plan.proposedDigest,
            schemaVersion: MONITORING_CONFIG_SCHEMA_VERSION,
            effectiveConfig: plan.proposedMode === 'managed' ? plan.proposedConfig : null,
            previousRevision: fresh.desiredRevision > 0 ? fresh.desiredRevision : null,
            previousDigest: fresh.desiredDigest,
            source: options.source ?? plan.source,
            action: options.action ?? plan.action,
            actorType: actor.type ?? 'user',
            actorId: actor.id,
            profileId: plan.proposedProfileId,
            reason: options.reason ?? plan.reason ?? null,
            createdAt: now,
          })
          .run()
        remotePublished = true
      }
      this.db
        .update(agentConfigurationMachines)
        .set(values)
        .where(eq(agentConfigurationMachines.machineId, plan.machine.id))
        .run()
      return {
        revision,
        changed: true,
        status: (values.deliveryStatus as string | undefined) ?? fresh.deliveryStatus,
      }
    })()
    if (result.changed) {
      const change =
        options.action === 'rollback'
          ? 'reverted'
          : plan.proposedMode === 'local'
            ? 'local'
            : 'desired'
      this.emitChange(
        plan.machine.id,
        change,
        result.status,
        result.revision ?? plan.row.desiredRevision,
      )
    }
    if (remotePublished) {
      this.delivery.publishMachine(plan.machine.id, now)
    }
    return result
  }

  getCatalog() {
    return catalogDto()
  }

  getDefaults() {
    return defaultsDto(getDefaultsRow(this.db))
  }

  getOverview() {
    const machineRows = this.db.select().from(machines).orderBy(machines.displayName).all()
    for (const machine of machineRows) this.ensureState(machine.id)
    return buildOverview(this.db, machineRows, (id) => this.rawState(id) as StateRow)
  }

  getMachineConfiguration(machineId: string) {
    const machine = this.requireMachine(machineId)
    const row = this.ensureState(machineId)
    return buildMachineConfigurationDto(this.db, machine, row)
  }

  listProfiles(): AgentConfigurationProfileDTO[] {
    return this.db
      .select()
      .from(agentConfigurationProfiles)
      .orderBy(agentConfigurationProfiles.name)
      .all()
      .map((row) => profileDto(this.db, row))
  }

  getProfile(profileId: string): AgentConfigurationProfileDTO {
    const row = this.getProfileRow(profileId)
    if (!row) throw new AgentConfigurationError(404, 'profile_not_found', 'Profile not found')
    return profileDto(this.db, row)
  }

  private assertUniqueProfileName(name: string, excludeId?: string): void {
    const normalized = name.trim().toLowerCase()
    const existing = this.db
      .select()
      .from(agentConfigurationProfiles)
      .all()
      .find((row) => row.id !== excludeId && row.name.trim().toLowerCase() === normalized)
    if (existing) {
      conflict('profile_name_conflict', 'A profile with this name already exists', {
        profileId: existing.id,
      })
    }
  }

  private validateProfileName(name: unknown): string {
    if (typeof name !== 'string' || !profileNameValid(name)) {
      throw new AgentConfigurationError(
        400,
        'invalid_profile_name',
        'Profile name must be between 1 and 80 characters',
      )
    }
    return name.trim()
  }

  private validateProfileDescription(description: unknown): string {
    if (description === undefined) return ''
    if (typeof description !== 'string' || description.length > 500) {
      throw new AgentConfigurationError(
        400,
        'invalid_profile_description',
        'Profile description must be at most 500 characters',
      )
    }
    return description.trim()
  }

  private validatePatchInput(
    settings: unknown,
    resetFields?: string[],
  ): {
    patch: MonitoringConfigPatch
    resets: string[]
  } {
    let patch: MonitoringConfigPatch = {}
    if (settings !== undefined) {
      const checked = validateConfigPatch(settings)
      if (!checked.ok || !checked.patch) {
        const issue = checked.issues[0]
        throw new AgentConfigurationError(
          400,
          'invalid_configuration',
          issue?.message ?? 'Invalid configuration settings',
          { issues: checked.issues },
        )
      }
      patch = checked.patch
    }
    const resets = resetFields ?? []
    if (!Array.isArray(resets) || resets.some((field) => typeof field !== 'string')) {
      throw new AgentConfigurationError(
        400,
        'invalid_reset',
        'resetFields must be an array of field names',
      )
    }
    const invalid = invalidResetFields(resets)
    if (invalid.length > 0) {
      throw new AgentConfigurationError(
        400,
        'invalid_reset',
        `Unknown field(s) to reset: ${invalid.join(', ')}`,
      )
    }
    return { patch, resets: validResetFields(resets) }
  }

  createProfile(
    input: { name: string; description?: string; settings?: MonitoringConfigPatch },
    actor: ActorContext,
  ): AgentConfigurationProfileDTO {
    const name = this.validateProfileName(input.name)
    this.assertUniqueProfileName(name)
    const description = this.validateProfileDescription(input.description)
    const { patch } = this.validatePatchInput(input.settings)
    const id = randomUUID()
    const now = Date.now()
    this.db
      .insert(agentConfigurationProfiles)
      .values({
        id,
        name,
        description,
        settings: patch,
        version: 1,
        createdAt: now,
        createdBy: actor.id,
        updatedAt: now,
        updatedBy: actor.id,
      })
      .run()
    this.bus.emit('agent.configuration.summary.changed', { machineId: null })
    return this.getProfile(id)
  }

  duplicateProfile(
    profileId: string,
    input: { name?: string; description?: string },
    actor: ActorContext,
  ): AgentConfigurationProfileDTO {
    const source = this.getProfileRow(profileId)
    if (!source) throw new AgentConfigurationError(404, 'profile_not_found', 'Profile not found')
    let name = input.name?.trim()
    if (!name) {
      const base = `${source.name} (copy)`
      name = base
      let suffix = 2
      while (true) {
        const normalized = name.trim().toLowerCase()
        const exists = this.db
          .select({ name: agentConfigurationProfiles.name })
          .from(agentConfigurationProfiles)
          .all()
          .some((row) => row.name.trim().toLowerCase() === normalized)
        if (!exists) break
        name = `${base} ${suffix}`
        suffix += 1
      }
    }
    return this.createProfile(
      {
        name,
        description: input.description ?? source.description,
        settings: source.settings as MonitoringConfigPatch,
      },
      actor,
    )
  }

  deletionImpact(profileId: string): ProfileDeletionImpactDTO {
    const profile = this.getProfileRow(profileId)
    if (!profile) throw new AgentConfigurationError(404, 'profile_not_found', 'Profile not found')
    const assigned = this.db
      .select({
        id: machines.id,
        displayName: machines.displayName,
        hostname: machines.hostname,
        mode: agentConfigurationMachines.mode,
      })
      .from(agentConfigurationMachines)
      .innerJoin(machines, eq(machines.id, agentConfigurationMachines.machineId))
      .where(eq(agentConfigurationMachines.profileId, profileId))
      .all()
    return {
      profile: profileDto(this.db, profile),
      assignedCount: assigned.length,
      machines: assigned,
      options: ['reassign', 'global', 'keep-as-overrides'],
    }
  }

  private computeLayerPlans(
    machineRows: MachineRow[],
    draft: LayerDraft,
    kind: 'global' | 'profile',
  ): Array<{ plan: MachinePlan; layerPlan: LayerPlan }> {
    const plans: Array<{ plan: MachinePlan; layerPlan: LayerPlan }> = []
    for (const machine of machineRows) {
      const row = this.ensureState(machine.id)
      if (row.mode !== 'managed') continue
      const layerPlan = this.planLayerChange(machine, row, draft)
      if (
        kind === 'profile' &&
        draft.profileDraft &&
        row.profileId !== draft.profileDraft.profileId
      ) {
        continue
      }
      // planMachine is used for publishing/applying; build a compatible plan from layerPlan.
      const checked = validateMonitoringConfig(layerPlan.proposedConfig)
      const validationIssues: MonitoringValidationIssue[] = []
      if (!checked.ok) validationIssues.push(...checked.issues)
      if (row.reportedSupportedCollectors) {
        const supported = new Set(row.reportedSupportedCollectors)
        const missing = layerPlan.proposedConfig.enabledCollectors.filter(
          (id) => !supported.has(id),
        )
        if (missing.length > 0) {
          validationIssues.push({
            field: 'enabledCollectors',
            code: 'unsupported_collector',
            message: `This agent does not support collector(s): ${missing.join(', ')}`,
          })
        }
      }
      const supports = supportsManagedConfig(machine)
      const online = isMachineOnline(machine)
      const revisionNeeded =
        validationIssues.length === 0 &&
        (row.desiredRevision < 1 ||
          row.desiredDigest !== layerPlan.proposedDigest ||
          !row.desiredConfig)
      const newRevision = revisionNeeded ? row.desiredRevision + 1 : null
      const warnings: string[] = []
      if (!supports) {
        warnings.push(
          'This agent does not advertise monitoring_config.v1. Centralized configuration will not be delivered until the agent is upgraded.',
        )
      }
      if (!online)
        warnings.push(
          'The agent is offline. The latest configuration will be delivered when it reconnects.',
        )
      if (row.appliedLimitations && (row.appliedLimitations as unknown[]).length > 0) {
        warnings.push(
          'The agent reported local restrictions and may apply a limited configuration.',
        )
      }
      const expectedDelivery: MachineConfigurationPreviewDTO['expectedDelivery'] =
        validationIssues.length > 0
          ? 'rejected'
          : !revisionNeeded
            ? row.deliveryStatus === 'synchronized' || row.deliveryStatus === 'limited'
              ? (row.deliveryStatus as never)
              : (row.deliveryStatus as never)
            : !supports
              ? 'unsupported'
              : online
                ? 'awaiting-ack'
                : 'pending-reconnect'
      const preview: MachineConfigurationPreviewDTO = {
        machineId: machine.id,
        machineName: machine.displayName,
        currentOwnership: 'managed',
        proposedOwnership: 'managed',
        ownershipChange: null,
        currentProfileId: row.profileId,
        proposedProfileId: row.profileId,
        proposedProfileName: this.getProfileRow(row.profileId)?.name ?? null,
        currentOverrides: row.overrides as MonitoringConfigPatch,
        proposedOverrides: row.overrides as MonitoringConfigPatch,
        currentConfig: parseStoredConfig(row.desiredConfig) ?? layerPlan.beforeConfig,
        proposedConfig: layerPlan.proposedConfig,
        changes: diffMonitoringConfigs(layerPlan.beforeConfig, layerPlan.proposedConfig),
        changed: revisionNeeded,
        origins: layerPlan.proposedOrigins,
        validationIssues,
        warnings,
        supportsManagement: supports,
        online,
        unsupported: !supports,
        locallyRestricted: ((row.appliedLimitations ?? []) as unknown[]).length > 0,
        expectedDelivery,
        expectedRevision: revisionNeeded ? newRevision : row.desiredRevision || null,
        generation: row.generation,
        digest: revisionNeeded ? layerPlan.proposedDigest : row.desiredDigest,
        expectedVersion: row.version,
        currentStatus: row.deliveryStatus as never,
      }
      const plan = {
        machine,
        row,
        proposedMode: 'managed' as const,
        proposedProfileId: row.profileId,
        proposedProfileName: this.getProfileRow(row.profileId)?.name ?? null,
        proposedOverrides: row.overrides as MonitoringConfigPatch,
        proposedConfig: layerPlan.proposedConfig,
        proposedDigest: layerPlan.proposedDigest,
        revisionNeeded,
        newRevision,
        metadataChanged: false,
        willMutate: revisionNeeded,
        validationIssues,
        warnings,
        preview,
        fingerprint: previewFingerprint({
          kind,
          machineId: machine.id,
          version: row.version,
          desiredRevision: row.desiredRevision,
          proposedDigest: layerPlan.proposedDigest,
          globalSettings: patchFingerprintValue(draft.globalSettings),
          profileDraft: draft.profileDraft ?? null,
        }),
        supports,
        online,
        rollbackTarget: null,
        source: kind === 'global' ? 'global' : 'profile',
        action: kind === 'global' ? 'global-defaults.update' : 'profile.update',
        reason: null,
      } satisfies MachinePlan
      plans.push({ plan, layerPlan })
    }
    return plans
  }

  private planLayerChange(machine: MachineRow, row: StateRow, draft: LayerDraft): LayerPlan {
    void machine
    const current = this.layerContext(row)
    const profile = draft.profileDraft
    const proposedProfilePatch =
      profile && row.profileId === profile.profileId ? profile.settings : current.profilePatch
    const proposed = resolveMonitoringConfig({
      global: draft.globalSettings,
      profile: proposedProfilePatch,
      machine: row.overrides as MonitoringConfigPatch,
    })
    return {
      beforeConfig: parseStoredConfig(row.desiredConfig) ?? current.resolved.config,
      beforeOrigins: current.resolved.origins,
      proposedConfig: proposed.config,
      proposedDigest: configDigest('managed', proposed.config),
      proposedOrigins: proposed.origins,
    }
  }

  previewGlobal(
    draft: {
      settings?: MonitoringConfigPatch
      resetFields?: string[]
    },
    options: { issue?: boolean } = {},
  ): AgentConfigurationPreviewDTO {
    const current = getDefaultsRow(this.db)?.settings as MonitoringConfigPatch | undefined
    const { patch, resets } = this.validatePatchInput(draft.settings, draft.resetFields)
    const proposed = resetPatchFields(mergePatches(current ?? {}, patch), resets)
    const layerDraft: LayerDraft = { globalSettings: proposed }
    const machineRows = this.db.select().from(machines).all()
    const computed = this.computeLayerPlans(machineRows, layerDraft, 'global')
    const globalVersion = getDefaultsRow(this.db)?.version ?? 1
    const profiles = this.db.select().from(agentConfigurationProfiles).all()
    const fingerprint = previewFingerprint({
      kind: 'global',
      globalVersion,
      proposed: patchFingerprintValue(proposed),
      machines: computed.map(({ plan }) => ({
        id: plan.machine.id,
        version: plan.row.version,
        desiredRevision: plan.row.desiredRevision,
        desiredDigest: plan.row.desiredDigest,
      })),
      profiles: profiles.map((profile) => ({ id: profile.id, version: profile.version })),
    })
    const previews = computed.map(({ plan }) => plan.preview)
    return this.previewEnvelope('global', fingerprint, previews, {
      issue: options.issue,
      scope: { kind: 'global' },
    })
  }

  private previewEnvelope(
    kind: AgentConfigurationPreviewDTO['kind'],
    fingerprint: string,
    previews: MachineConfigurationPreviewDTO[],
    options: { issue?: boolean; scope?: PreviewScope } = {},
  ): AgentConfigurationPreviewDTO {
    const issued =
      options.issue === false
        ? { generatedAt: this.previews.now(), expiresAt: this.previews.now() + 15 * 60_000 }
        : this.issuePreview(fingerprint, options.scope ?? { kind: kind as PreviewScope['kind'] })
    return {
      fingerprint,
      generatedAt: issued.generatedAt,
      kind,
      expiresAt: issued.expiresAt,
      machines: previews,
      summary: {
        total: previews.length,
        changed: previews.filter(
          (preview) => preview.changed && preview.validationIssues.length === 0,
        ).length,
        unchanged: previews.filter(
          (preview) => !preview.changed && preview.validationIssues.length === 0,
        ).length,
        invalid: previews.filter((preview) => preview.validationIssues.length > 0).length,
        offline: previews.filter((preview) => !preview.online).length,
        unsupported: previews.filter((preview) => preview.unsupported).length,
        locallyRestricted: previews.filter((preview) => preview.locallyRestricted).length,
      },
    }
  }

  updateGlobalDefaults(
    input: GlobalUpdateInput,
    actor: ActorContext,
  ): {
    defaults: AgentConfigurationDefaultsDTO
    preview: AgentConfigurationPreviewDTO
    results: Array<{
      machineId: string
      machineName: string
      status: string
      code?: string
      message?: string
      revision?: number | null
    }>
    summary: { total: number; changed: number; unchanged: number; errors: number }
  } {
    const defaultsRow = ensureDefaultsRow(this.db)
    this.requireExpectedVersion(
      input.expectedVersion,
      defaultsRow.version,
      'Global defaults changed by another request. Refresh and review your changes.',
    )
    const { patch, resets } = this.validatePatchInput(input.settings, input.resetFields)
    const proposed = resetPatchFields(
      mergePatches(defaultsRow.settings as MonitoringConfigPatch, patch),
      resets,
    )
    const preview = this.previewGlobal({ settings: proposed }, { issue: false })
    this.verifyPreviewIssued(
      input.previewFingerprint,
      preview.fingerprint,
      { kind: 'global' },
      { required: true },
    )
    const machineRows = this.db.select().from(machines).all()
    const computed = this.computeLayerPlans(machineRows, { globalSettings: proposed }, 'global')
    const now = Date.now()
    const changedIds: string[] = []
    const results: Array<{
      machineId: string
      machineName: string
      status: string
      code?: string
      message?: string
      revision?: number | null
    }> = []
    this.sqlite.transaction(() => {
      this.db
        .update(agentConfigurationDefaults)
        .set({
          settings: proposed,
          version: defaultsRow.version + 1,
          updatedAt: now,
          updatedBy: actor.id,
        })
        .where(eq(agentConfigurationDefaults.id, 'global'))
        .run()
      for (const { plan } of computed) {
        if (plan.validationIssues.length > 0) {
          results.push({
            machineId: plan.machine.id,
            machineName: plan.machine.displayName,
            status: 'error',
            code: plan.validationIssues[0]!.code,
            message: plan.validationIssues[0]!.message,
          })
          continue
        }
        if (!plan.revisionNeeded) {
          results.push({
            machineId: plan.machine.id,
            machineName: plan.machine.displayName,
            status: 'unchanged',
          })
          continue
        }
        const fresh = this.rawState(plan.machine.id)
        if (!fresh) continue
        const revision = fresh.desiredRevision + 1
        this.db
          .update(agentConfigurationMachines)
          .set({
            desiredRevision: revision,
            desiredDigest: plan.proposedDigest,
            desiredConfig: plan.proposedConfig,
            deliveryStatus: plan.supports ? 'pending' : 'unsupported',
            retryCount: 0,
            nextRetryAt: null,
            lastFailureCode: null,
            lastFailureRevision: null,
            lastFailureAt: null,
            updatedAt: now,
            updatedBy: actor.id,
          })
          .where(eq(agentConfigurationMachines.machineId, plan.machine.id))
          .run()
        this.db
          .insert(agentConfigurationRevisions)
          .values({
            machineId: plan.machine.id,
            revision,
            generation: fresh.generation,
            mode: 'managed',
            digest: plan.proposedDigest as string,
            schemaVersion: MONITORING_CONFIG_SCHEMA_VERSION,
            effectiveConfig: plan.proposedConfig,
            previousRevision: fresh.desiredRevision > 0 ? fresh.desiredRevision : null,
            previousDigest: fresh.desiredDigest,
            source: 'global',
            action: 'global-defaults.update',
            actorType: actor.type ?? 'user',
            actorId: actor.id,
            profileId: fresh.profileId,
            reason: input.reason?.trim() || null,
            createdAt: now,
          })
          .run()
        changedIds.push(plan.machine.id)
        results.push({
          machineId: plan.machine.id,
          machineName: plan.machine.displayName,
          status: 'changed',
          revision,
        })
      }
    })()
    for (const machineId of changedIds) {
      this.emitChange(
        machineId,
        'desired',
        'pending',
        this.rawState(machineId)?.desiredRevision ?? 0,
      )
      this.delivery.publishMachine(machineId, now)
    }
    this.bus.emit('agent.configuration.summary.changed', { machineId: null })
    return {
      defaults: this.getDefaults(),
      preview,
      results,
      summary: {
        total: results.length,
        changed: results.filter((item) => item.status === 'changed').length,
        unchanged: results.filter((item) => item.status === 'unchanged').length,
        errors: results.filter((item) => item.status === 'error').length,
      },
    }
  }

  previewProfile(
    profileId: string | null,
    draft: {
      name?: string
      description?: string
      settings?: MonitoringConfigPatch
      resetFields?: string[]
    },
    options: { issue?: boolean } = {},
  ): AgentConfigurationPreviewDTO {
    const existing = profileId ? this.getProfileRow(profileId) : undefined
    if (profileId && !existing) {
      throw new AgentConfigurationError(404, 'profile_not_found', 'Profile not found')
    }
    const { patch, resets } = this.validatePatchInput(draft.settings, draft.resetFields)
    const proposed = existing
      ? resetPatchFields(mergePatches(existing.settings as MonitoringConfigPatch, patch), resets)
      : normalizePatch(patch)
    const global = this.getGlobalSettings()
    const machineRows = this.db.select().from(machines).all()
    const computed: Array<{ plan: MachinePlan }> = []
    for (const machine of machineRows) {
      const row = this.ensureState(machine.id)
      if (row.mode !== 'managed') continue
      if (profileId && row.profileId !== profileId) continue
      if (!profileId) continue
      const layerPlan = this.planLayerChange(machine, row, {
        globalSettings: global,
        profileDraft: { profileId, settings: proposed },
      })
      const checked = validateMonitoringConfig(layerPlan.proposedConfig)
      const validationIssues: MonitoringValidationIssue[] = []
      if (!checked.ok) validationIssues.push(...checked.issues)
      if (row.reportedSupportedCollectors) {
        const supported = new Set(row.reportedSupportedCollectors)
        const missing = layerPlan.proposedConfig.enabledCollectors.filter(
          (id) => !supported.has(id),
        )
        if (missing.length > 0) {
          validationIssues.push({
            field: 'enabledCollectors',
            code: 'unsupported_collector',
            message: `This agent does not support collector(s): ${missing.join(', ')}`,
          })
        }
      }
      const supports = supportsManagedConfig(machine)
      const online = isMachineOnline(machine)
      const revisionNeeded =
        validationIssues.length === 0 &&
        (row.desiredRevision < 1 ||
          row.desiredDigest !== layerPlan.proposedDigest ||
          !row.desiredConfig)
      const newRevision = revisionNeeded ? row.desiredRevision + 1 : null
      const warnings: string[] = []
      if (!supports) {
        warnings.push(
          'This agent does not advertise monitoring_config.v1. Centralized configuration will not be delivered until the agent is upgraded.',
        )
      }
      if (!online)
        warnings.push(
          'The agent is offline. The latest configuration will be delivered when it reconnects.',
        )
      const preview: MachineConfigurationPreviewDTO = {
        machineId: machine.id,
        machineName: machine.displayName,
        currentOwnership: 'managed',
        proposedOwnership: 'managed',
        ownershipChange: null,
        currentProfileId: row.profileId,
        proposedProfileId: row.profileId,
        proposedProfileName: existing?.name ?? null,
        currentOverrides: row.overrides as MonitoringConfigPatch,
        proposedOverrides: row.overrides as MonitoringConfigPatch,
        currentConfig: parseStoredConfig(row.desiredConfig) ?? layerPlan.beforeConfig,
        proposedConfig: layerPlan.proposedConfig,
        changes: diffMonitoringConfigs(layerPlan.beforeConfig, layerPlan.proposedConfig),
        changed: revisionNeeded,
        origins: layerPlan.proposedOrigins,
        validationIssues,
        warnings,
        supportsManagement: supports,
        online,
        unsupported: !supports,
        locallyRestricted: ((row.appliedLimitations ?? []) as unknown[]).length > 0,
        expectedDelivery:
          validationIssues.length > 0
            ? 'rejected'
            : !revisionNeeded
              ? (row.deliveryStatus as never)
              : !supports
                ? 'unsupported'
                : online
                  ? 'awaiting-ack'
                  : 'pending-reconnect',
        expectedRevision: revisionNeeded ? newRevision : row.desiredRevision || null,
        generation: row.generation,
        digest: revisionNeeded ? layerPlan.proposedDigest : row.desiredDigest,
        expectedVersion: row.version,
        currentStatus: row.deliveryStatus as never,
      }
      computed.push({
        plan: {
          machine,
          row,
          proposedMode: 'managed',
          proposedProfileId: row.profileId,
          proposedProfileName: existing?.name ?? null,
          proposedOverrides: row.overrides as MonitoringConfigPatch,
          proposedConfig: layerPlan.proposedConfig,
          proposedDigest: layerPlan.proposedDigest,
          revisionNeeded,
          newRevision,
          metadataChanged: false,
          willMutate: revisionNeeded,
          validationIssues,
          warnings,
          preview,
          fingerprint: '',
          supports,
          online,
          rollbackTarget: null,
          source: 'profile',
          action: 'profile.update',
          reason: null,
        },
      })
    }
    const fingerprint = previewFingerprint({
      kind: 'profile',
      profileId,
      version: existing?.version ?? null,
      proposed: patchFingerprintValue(proposed),
      machines: computed.map(({ plan }) => ({
        id: plan.machine.id,
        version: plan.row.version,
        desiredRevision: plan.row.desiredRevision,
        desiredDigest: plan.row.desiredDigest,
      })),
      globalVersion: getDefaultsRow(this.db)?.version ?? 1,
    })
    return this.previewEnvelope(
      'profile',
      fingerprint,
      computed.map(({ plan }) => plan.preview),
      { issue: options.issue, scope: { kind: 'profile', profileId } },
    )
  }

  updateProfile(
    profileId: string,
    input: ProfileUpdateInput,
    actor: ActorContext,
  ): {
    profile: AgentConfigurationProfileDTO
    results: Array<{
      machineId: string
      machineName: string
      status: string
      code?: string
      message?: string
      revision?: number | null
    }>
    summary: { total: number; changed: number; unchanged: number; errors: number }
  } {
    const existing = this.getProfileRow(profileId)
    if (!existing) throw new AgentConfigurationError(404, 'profile_not_found', 'Profile not found')
    this.requireExpectedVersion(
      input.expectedVersion,
      existing.version,
      'Profile changed by another request. Refresh and review your changes.',
    )
    const name = input.name !== undefined ? this.validateProfileName(input.name) : existing.name
    if (name !== existing.name) this.assertUniqueProfileName(name, profileId)
    const description =
      input.description !== undefined
        ? this.validateProfileDescription(input.description)
        : existing.description
    const { patch, resets } = this.validatePatchInput(input.settings, input.resetFields)
    const proposed = resetPatchFields(
      mergePatches(existing.settings as MonitoringConfigPatch, patch),
      resets,
    )
    const settingsChanged =
      patchFingerprintValue(proposed) !==
      patchFingerprintValue(existing.settings as MonitoringConfigPatch)
    const metadataChanged = name !== existing.name || description !== existing.description
    if (!settingsChanged && !metadataChanged) {
      return {
        profile: this.getProfile(profileId),
        results: [],
        summary: { total: 0, changed: 0, unchanged: 0, errors: 0 },
      }
    }
    const now = Date.now()
    if (!settingsChanged) {
      this.db
        .update(agentConfigurationProfiles)
        .set({
          name,
          description,
          version: existing.version + 1,
          updatedAt: now,
          updatedBy: actor.id,
        })
        .where(eq(agentConfigurationProfiles.id, profileId))
        .run()
      this.bus.emit('agent.configuration.summary.changed', { machineId: null })
      return {
        profile: this.getProfile(profileId),
        results: [],
        summary: { total: 0, changed: 0, unchanged: 0, errors: 0 },
      }
    }
    const preview = this.previewProfile(profileId, { settings: proposed }, { issue: false })
    this.verifyPreviewIssued(
      input.previewFingerprint,
      preview.fingerprint,
      { kind: 'profile', profileId },
      { required: true },
    )
    const global = this.getGlobalSettings()
    const machineRows = this.db.select().from(machines).all()
    const changedIds: string[] = []
    const results: Array<{
      machineId: string
      machineName: string
      status: string
      code?: string
      message?: string
      revision?: number | null
    }> = []
    this.sqlite.transaction(() => {
      this.db
        .update(agentConfigurationProfiles)
        .set({
          name,
          description,
          settings: proposed,
          version: existing.version + 1,
          updatedAt: now,
          updatedBy: actor.id,
        })
        .where(eq(agentConfigurationProfiles.id, profileId))
        .run()
      for (const machine of machineRows) {
        const row = this.rawState(machine.id) ?? this.ensureState(machine.id, now)
        if (row.mode !== 'managed' || row.profileId !== profileId) continue
        const layerPlan = this.planLayerChange(machine, row, {
          globalSettings: global,
          profileDraft: { profileId, settings: proposed },
        })
        const checked = validateMonitoringConfig(layerPlan.proposedConfig)
        const issues: MonitoringValidationIssue[] = checked.ok ? [] : [...checked.issues]
        if (row.reportedSupportedCollectors) {
          const supported = new Set(row.reportedSupportedCollectors)
          const missing = layerPlan.proposedConfig.enabledCollectors.filter(
            (id) => !supported.has(id),
          )
          if (missing.length > 0) {
            issues.push({
              field: 'enabledCollectors',
              code: 'unsupported_collector',
              message: `This agent does not support collector(s): ${missing.join(', ')}`,
            })
          }
        }
        if (issues.length > 0) {
          results.push({
            machineId: machine.id,
            machineName: machine.displayName,
            status: 'error',
            code: issues[0]!.code,
            message: issues[0]!.message,
          })
          continue
        }
        if (
          row.desiredDigest === layerPlan.proposedDigest &&
          row.desiredRevision > 0 &&
          row.desiredConfig
        ) {
          results.push({
            machineId: machine.id,
            machineName: machine.displayName,
            status: 'unchanged',
          })
          continue
        }
        const revision = row.desiredRevision + 1
        const supports = supportsManagedConfig(machine)
        this.db
          .update(agentConfigurationMachines)
          .set({
            desiredRevision: revision,
            desiredDigest: layerPlan.proposedDigest,
            desiredConfig: layerPlan.proposedConfig,
            deliveryStatus: supports ? 'pending' : 'unsupported',
            retryCount: 0,
            nextRetryAt: null,
            lastFailureCode: null,
            lastFailureRevision: null,
            lastFailureAt: null,
            updatedAt: now,
            updatedBy: actor.id,
          })
          .where(eq(agentConfigurationMachines.machineId, machine.id))
          .run()
        this.db
          .insert(agentConfigurationRevisions)
          .values({
            machineId: machine.id,
            revision,
            generation: row.generation,
            mode: 'managed',
            digest: layerPlan.proposedDigest,
            schemaVersion: MONITORING_CONFIG_SCHEMA_VERSION,
            effectiveConfig: layerPlan.proposedConfig,
            previousRevision: row.desiredRevision > 0 ? row.desiredRevision : null,
            previousDigest: row.desiredDigest,
            source: 'profile',
            action: 'profile.update',
            actorType: actor.type ?? 'user',
            actorId: actor.id,
            profileId,
            reason: input.reason?.trim() || null,
            createdAt: now,
          })
          .run()
        changedIds.push(machine.id)
        results.push({
          machineId: machine.id,
          machineName: machine.displayName,
          status: 'changed',
          revision,
        })
      }
    })()
    for (const machineId of changedIds) {
      this.emitChange(
        machineId,
        'desired',
        'pending',
        this.rawState(machineId)?.desiredRevision ?? 0,
      )
      this.delivery.publishMachine(machineId, now)
    }
    this.bus.emit('agent.configuration.summary.changed', { machineId: null })
    return {
      profile: this.getProfile(profileId),
      results,
      summary: {
        total: results.length,
        changed: results.filter((item) => item.status === 'changed').length,
        unchanged: results.filter((item) => item.status === 'unchanged').length,
        errors: results.filter((item) => item.status === 'error').length,
      },
    }
  }

  deleteProfile(
    profileId: string,
    input: {
      strategy?: 'reassign' | 'global' | 'keep-as-overrides'
      targetProfileId?: string | null
      expectedVersion?: number
    },
    actor: ActorContext,
  ): {
    deleted: boolean
    strategy: string
    results: Array<{ machineId: string; status: string; revision?: number | null }>
    summary: { reassigned: number; changed: number; unchanged: number }
  } {
    const existing = this.getProfileRow(profileId)
    if (!existing) throw new AgentConfigurationError(404, 'profile_not_found', 'Profile not found')
    this.requireExpectedVersion(
      input.expectedVersion,
      existing.version,
      'Profile changed by another request. Refresh and review your changes.',
    )
    const impact = this.deletionImpact(profileId)
    if (impact.assignedCount > 0 && !input.strategy) {
      conflict(
        'profile_in_use',
        'This profile is assigned to machines. Choose how to reassign them before deleting.',
        {
          assignedCount: impact.assignedCount,
          machines: impact.machines,
          options: impact.options,
        },
      )
    }
    const strategy = input.strategy ?? 'global'
    if (strategy === 'reassign') {
      if (!input.targetProfileId || input.targetProfileId === profileId) {
        throw new AgentConfigurationError(
          400,
          'invalid_reassignment',
          'A different target profile is required',
        )
      }
      if (!this.getProfileRow(input.targetProfileId)) {
        throw new AgentConfigurationError(
          400,
          'invalid_reassignment',
          'The target profile does not exist',
        )
      }
    }
    const assignedRows = this.db
      .select()
      .from(agentConfigurationMachines)
      .where(eq(agentConfigurationMachines.profileId, profileId))
      .all()
    const plans: Array<{
      plan: MachinePlan
      proposedProfileId: string | null
      proposedOverrides: MonitoringConfigPatch
    }> = []
    for (const row of assignedRows) {
      if (row.mode !== 'managed') {
        plans.push({
          plan: this.planMachine(
            row.machineId,
            { mode: 'local' },
            { source: 'profile', action: 'profile.delete' },
          ),
          proposedProfileId: null,
          proposedOverrides: {},
        })
        continue
      }
      if (strategy === 'reassign') {
        const plan = this.planMachine(
          row.machineId,
          { profileId: input.targetProfileId, expectedVersion: row.version },
          { source: 'profile', action: 'profile.delete' },
        )
        plans.push({
          plan,
          proposedProfileId: input.targetProfileId!,
          proposedOverrides: plan.proposedOverrides,
        })
      } else if (strategy === 'keep-as-overrides') {
        const overrides = mergePatches(
          existing.settings as MonitoringConfigPatch,
          row.overrides as MonitoringConfigPatch,
        )
        const plan = this.planMachine(
          row.machineId,
          { profileId: null, overrides, expectedVersion: row.version },
          { source: 'profile', action: 'profile.delete' },
        )
        plans.push({ plan, proposedProfileId: null, proposedOverrides: overrides })
      } else {
        const plan = this.planMachine(
          row.machineId,
          { profileId: null, expectedVersion: row.version },
          { source: 'profile', action: 'profile.delete' },
        )
        plans.push({ plan, proposedProfileId: null, proposedOverrides: plan.proposedOverrides })
      }
    }
    const now = Date.now()
    const changedIds: string[] = []
    const results: Array<{ machineId: string; status: string; revision?: number | null }> = []
    this.sqlite.transaction(() => {
      this.db
        .delete(agentConfigurationProfiles)
        .where(eq(agentConfigurationProfiles.id, profileId))
        .run()
      for (const { plan, proposedProfileId, proposedOverrides } of plans) {
        if (plan.validationIssues.length > 0) {
          results.push({ machineId: plan.machine.id, status: 'error' })
          continue
        }
        const fresh = this.rawState(plan.machine.id)
        if (!fresh) continue
        if (!plan.revisionNeeded) {
          if (
            fresh.profileId !== proposedProfileId ||
            JSON.stringify(fresh.overrides) !== JSON.stringify(proposedOverrides)
          ) {
            this.db
              .update(agentConfigurationMachines)
              .set({
                profileId: proposedProfileId,
                overrides: proposedOverrides,
                version: fresh.version + 1,
                updatedAt: now,
                updatedBy: actor.id,
              })
              .where(eq(agentConfigurationMachines.machineId, plan.machine.id))
              .run()
            results.push({ machineId: plan.machine.id, status: 'reassigned' })
          } else {
            results.push({ machineId: plan.machine.id, status: 'unchanged' })
          }
          continue
        }
        const revision = fresh.desiredRevision + 1
        this.db
          .update(agentConfigurationMachines)
          .set({
            mode: 'managed',
            profileId: proposedProfileId,
            overrides: proposedOverrides,
            version: fresh.version + 1,
            desiredRevision: revision,
            desiredDigest: plan.proposedDigest,
            desiredConfig: plan.proposedConfig,
            deliveryStatus: plan.supports ? 'pending' : 'unsupported',
            retryCount: 0,
            nextRetryAt: null,
            lastFailureCode: null,
            lastFailureRevision: null,
            lastFailureAt: null,
            updatedAt: now,
            updatedBy: actor.id,
          })
          .where(eq(agentConfigurationMachines.machineId, plan.machine.id))
          .run()
        this.db
          .insert(agentConfigurationRevisions)
          .values({
            machineId: plan.machine.id,
            revision,
            generation: fresh.generation,
            mode: 'managed',
            digest: plan.proposedDigest as string,
            schemaVersion: MONITORING_CONFIG_SCHEMA_VERSION,
            effectiveConfig: plan.proposedConfig,
            previousRevision: fresh.desiredRevision > 0 ? fresh.desiredRevision : null,
            previousDigest: fresh.desiredDigest,
            source: 'profile',
            action: 'profile.delete',
            actorType: actor.type ?? 'user',
            actorId: actor.id,
            profileId: proposedProfileId,
            reason: `Deleted profile "${existing.name}" (${strategy})`,
            createdAt: now,
          })
          .run()
        changedIds.push(plan.machine.id)
        results.push({ machineId: plan.machine.id, status: 'changed', revision })
      }
    })()
    for (const machineId of changedIds) {
      this.emitChange(
        machineId,
        'desired',
        'pending',
        this.rawState(machineId)?.desiredRevision ?? 0,
      )
      this.delivery.publishMachine(machineId, now)
    }
    this.bus.emit('agent.configuration.summary.changed', { machineId: null })
    return {
      deleted: true,
      strategy,
      results,
      summary: {
        reassigned: assignedRows.length,
        changed: results.filter((item) => item.status === 'changed').length,
        unchanged: results.filter(
          (item) => item.status === 'unchanged' || item.status === 'reassigned',
        ).length,
      },
    }
  }

  previewMachine(machineId: string, input: MachineProposalInput) {
    const plan = this.planMachine(machineId, input)
    const issued = this.issuePreview(plan.fingerprint, { kind: 'machine', machineId })
    return {
      fingerprint: plan.fingerprint,
      generatedAt: issued.generatedAt,
      expiresAt: issued.expiresAt,
      preview: plan.preview,
      machines: [plan.preview],
    }
  }

  updateMachineConfiguration(machineId: string, input: MachineProposalInput, actor: ActorContext) {
    const plan = this.planMachine(machineId, input)
    this.ensurePlanAllowed(plan, input)
    if (!plan.willMutate) {
      return {
        configuration: this.getMachineConfiguration(machineId),
        changed: false,
        revision: null,
        preview: plan.preview,
      }
    }
    const result = this.applyPlanInTransaction(plan, actor, {
      expectedVersion: input.expectedVersion ?? plan.row.version,
      source: plan.rollbackTarget ? 'rollback' : 'machine',
      action: plan.action,
      reason: input.reason,
    })
    return {
      configuration: this.getMachineConfiguration(machineId),
      changed: result.changed,
      revision: result.revision,
      preview: plan.preview,
    }
  }

  resetMachineConfiguration(
    machineId: string,
    input: {
      scope: 'overrides' | 'inheritance' | 'local'
      expectedVersion?: number
      previewFingerprint?: string
      reason?: string
    },
    actor: ActorContext,
  ) {
    const row = this.ensureState(machineId)
    if (input.scope === 'local') {
      return this.updateMachineConfiguration(
        machineId,
        {
          mode: 'local',
          expectedVersion: input.expectedVersion,
          previewFingerprint: input.previewFingerprint,
          reason: input.reason,
        },
        actor,
      )
    }
    if (input.scope === 'inheritance') {
      const fields = allOverrideFields(row.overrides as MonitoringConfigPatch)
      return this.updateMachineConfiguration(
        machineId,
        {
          profileId: null,
          resetOverrides: fields,
          expectedVersion: input.expectedVersion,
          previewFingerprint: input.previewFingerprint,
          reason: input.reason,
        },
        actor,
      )
    }
    const fields = allOverrideFields(row.overrides as MonitoringConfigPatch)
    return this.updateMachineConfiguration(
      machineId,
      {
        resetOverrides: fields,
        expectedVersion: input.expectedVersion,
        previewFingerprint: input.previewFingerprint,
        reason: input.reason,
      },
      actor,
    )
  }

  previewRollback(machineId: string, revision: number) {
    const plan = this.planMachine(
      machineId,
      { rollbackToRevision: revision },
      { forceRevision: true, source: 'rollback', action: 'rollback' },
    )
    const issued = this.issuePreview(plan.fingerprint, { kind: 'machine', machineId })
    return {
      fingerprint: plan.fingerprint,
      generatedAt: issued.generatedAt,
      expiresAt: issued.expiresAt,
      preview: plan.preview,
      machines: [plan.preview],
      targetRevision: revision,
    }
  }

  rollbackMachine(
    machineId: string,
    input: {
      revision: number
      expectedVersion?: number
      previewFingerprint?: string
      reason?: string
    },
    actor: ActorContext,
  ) {
    const plan = this.planMachine(
      machineId,
      {
        rollbackToRevision: input.revision,
        expectedVersion: input.expectedVersion,
        previewFingerprint: input.previewFingerprint,
        reason: input.reason,
      },
      { forceRevision: true, source: 'rollback', action: 'rollback' },
    )
    const proposalInput: MachineProposalInput = {
      rollbackToRevision: input.revision,
      expectedVersion: input.expectedVersion,
      previewFingerprint: input.previewFingerprint,
      reason: input.reason,
    }
    this.ensurePlanAllowed(plan, proposalInput)
    const result = this.applyPlanInTransaction(plan, actor, {
      expectedVersion: input.expectedVersion ?? plan.row.version,
      source: 'rollback',
      action: 'rollback',
      reason: input.reason ?? `Rollback to revision ${input.revision}`,
    })
    return {
      configuration: this.getMachineConfiguration(machineId),
      changed: result.changed,
      revision: result.revision,
      preview: plan.preview,
    }
  }

  retryMachine(
    machineId: string,
    input: { expectedVersion?: number; renewGeneration?: boolean; reason?: string },
    actor: ActorContext,
  ) {
    const machine = this.requireMachine(machineId)
    let row = this.ensureState(machineId)
    this.requireExpectedVersion(
      input.expectedVersion,
      row.version,
      'The configuration changed by another request. Refresh and review your changes.',
    )
    if (!supportsManagedConfig(machine)) {
      throw new AgentConfigurationError(
        422,
        'unsupported_agent',
        'This agent does not advertise monitoring_config.v1 and cannot receive centralized configuration',
      )
    }
    if (row.mode === 'local' && row.desiredRevision === 0) {
      return { configuration: this.getMachineConfiguration(machineId), changed: false }
    }
    const now = Date.now()
    if (input.renewGeneration) {
      const newGeneration = randomUUID()
      const revision = row.desiredRevision + 1
      const digest = row.mode === 'managed' ? row.desiredDigest : localSnapshotDigest()
      if (!digest)
        throw new AgentConfigurationError(
          400,
          'invalid_configuration',
          'No desired configuration to retry',
        )
      this.sqlite.transaction(() => {
        const fresh = this.rawState(machineId)
        if (!fresh) throw new AgentConfigurationError(404, 'machine_not_found', 'Machine not found')
        this.db
          .update(agentConfigurationMachines)
          .set({
            generation: newGeneration,
            version: fresh.version + 1,
            desiredRevision: revision,
            desiredDigest: digest,
            deliveryStatus: 'pending',
            retryCount: 0,
            nextRetryAt: null,
            lastFailureCode: null,
            lastFailureRevision: null,
            lastFailureAt: null,
            updatedAt: now,
            updatedBy: actor.id,
          })
          .where(eq(agentConfigurationMachines.machineId, machineId))
          .run()
        this.db
          .insert(agentConfigurationRevisions)
          .values({
            machineId,
            revision,
            generation: newGeneration,
            mode: fresh.mode,
            digest,
            schemaVersion: MONITORING_CONFIG_SCHEMA_VERSION,
            effectiveConfig:
              fresh.mode === 'managed' ? parseStoredConfig(fresh.desiredConfig) : null,
            previousRevision: fresh.desiredRevision > 0 ? fresh.desiredRevision : null,
            previousDigest: fresh.desiredDigest,
            source: 'retry',
            action: 'renew-generation',
            actorType: actor.type ?? 'user',
            actorId: actor.id,
            profileId: fresh.profileId,
            reason: input.reason?.trim() || 'Renew configuration lineage generation',
            createdAt: now,
          })
          .run()
      })()
      row = this.rawState(machineId) as StateRow
      this.emitChange(machineId, 'desired', 'pending', row.desiredRevision)
      this.delivery.publishMachine(machineId, now)
      return { configuration: this.getMachineConfiguration(machineId), changed: true }
    }
    if (row.deliveryStatus === 'out-of-sync' && row.lastFailureCode === 'agent_ahead_of_server') {
      conflict(
        'new_generation_required',
        'The agent reports a newer revision from this server lineage. Renew the generation before retrying.',
      )
    }
    if (row.deliveryStatus === 'unsupported') {
      throw new AgentConfigurationError(
        422,
        'unsupported_agent',
        'The agent does not support centralized configuration',
      )
    }
    this.db
      .update(agentConfigurationMachines)
      .set({
        deliveryStatus: 'pending',
        retryCount: 0,
        nextRetryAt: null,
        lastFailureCode: null,
        lastFailureRevision: null,
        lastFailureAt: null,
        updatedAt: now,
        updatedBy: actor.id,
      })
      .where(eq(agentConfigurationMachines.machineId, machineId))
      .run()
    this.emitChange(machineId, 'retrying', 'pending', row.desiredRevision)
    this.delivery.publishMachine(machineId, now)
    return { configuration: this.getMachineConfiguration(machineId), changed: true }
  }

  private validateBulkAction(action: BulkConfigurationAction): void {
    switch (action.type) {
      case 'assign-profile':
        if (!action.profileId || !this.getProfileRow(action.profileId)) {
          throw new AgentConfigurationError(400, 'invalid_profile', 'A valid profile is required')
        }
        break
      case 'set-overrides':
        if (action.overrides !== undefined) {
          const checked = validateConfigPatch(action.overrides)
          if (!checked.ok) {
            throw new AgentConfigurationError(
              400,
              'invalid_configuration',
              checked.issues[0]?.message ?? 'Invalid overrides',
              { issues: checked.issues },
            )
          }
        }
        break
      case 'set-mode':
        if (action.mode !== 'local' && action.mode !== 'managed') {
          throw new AgentConfigurationError(400, 'invalid_action', 'A target mode is required')
        }
        break
      case 'remove-profile':
      case 'reset-overrides':
      case 'retry':
        break
      default:
        throw new AgentConfigurationError(400, 'invalid_action', 'Unsupported bulk action')
    }
  }

  private planBulkMachine(
    machineId: string,
    action: BulkConfigurationAction,
  ): {
    plan: MachinePlan | null
    status: 'changed' | 'unchanged' | 'skipped' | 'error'
    code?: string
    message?: string
    preview: MachineConfigurationPreviewDTO
  } {
    const machine = this.machinesService.getRow(machineId)
    if (!machine) {
      const preview: MachineConfigurationPreviewDTO = {
        machineId,
        machineName: machineId,
        currentOwnership: 'local',
        proposedOwnership: 'local',
        ownershipChange: null,
        currentProfileId: null,
        proposedProfileId: null,
        proposedProfileName: null,
        currentOverrides: {},
        proposedOverrides: {},
        currentConfig: null,
        proposedConfig: null,
        changes: [],
        changed: false,
        origins: {},
        validationIssues: [
          { field: 'machineId', code: 'invalid_configuration', message: 'Machine not found' },
        ],
        warnings: [],
        supportsManagement: false,
        online: false,
        unsupported: true,
        locallyRestricted: false,
        expectedDelivery: 'unsupported',
        expectedRevision: null,
        generation: '',
        digest: null,
        expectedVersion: 0,
        currentStatus: 'local',
      }
      return {
        plan: null,
        status: 'error',
        code: 'machine_not_found',
        message: `Machine ${machineId} was not found`,
        preview,
      }
    }
    const row = this.ensureState(machineId)
    const supports = supportsManagedConfig(machine)
    const requiresManagedCapability =
      action.type === 'assign-profile' ||
      action.type === 'set-overrides' ||
      action.type === 'reset-overrides' ||
      (action.type === 'set-mode' && action.mode === 'managed')
    if (!supports && requiresManagedCapability) {
      const basePlan = this.planMachine(machineId, {})
      const preview: MachineConfigurationPreviewDTO = {
        ...basePlan.preview,
        changed: false,
        validationIssues: [
          ...basePlan.preview.validationIssues,
          {
            field: 'capability',
            code: 'unsupported_collector',
            message: 'Agent does not support centralized configuration',
          },
        ],
        warnings: [
          ...basePlan.preview.warnings,
          'Upgrade the agent to enable centralized configuration',
        ],
      }
      return {
        plan: null,
        status: 'error',
        code: 'unsupported_agent',
        message: 'Agent does not support centralized configuration',
        preview,
      }
    }
    if (action.type === 'retry') {
      const plan = this.planMachine(machineId, {}, {})
      const supports = supportsManagedConfig(machine)
      let status: 'changed' | 'unchanged' | 'skipped' | 'error' = 'unchanged'
      let code: string | undefined
      let message: string | undefined
      if (!supports) {
        status = 'error'
        code = 'unsupported_agent'
        message = 'Agent does not support centralized configuration'
      } else if (row.mode === 'local' && row.desiredRevision === 0) {
        status = 'unchanged'
      } else if (row.deliveryStatus === 'synchronized' || row.deliveryStatus === 'local') {
        status = 'unchanged'
      } else {
        status = 'changed'
      }
      const preview: MachineConfigurationPreviewDTO = {
        ...plan.preview,
        changed: status === 'changed',
        expectedDelivery:
          status === 'changed'
            ? isMachineOnline(machine)
              ? 'awaiting-ack'
              : 'pending-reconnect'
            : plan.preview.currentStatus,
      }
      return { plan, status, code, message, preview }
    }
    if (action.type === 'set-mode') {
      const input: MachineProposalInput = {
        mode: action.mode,
        expectedVersion: row.version,
        reason: action.reason,
      }
      const plan = this.planMachine(machineId, input)
      const fingerprint = previewFingerprint({
        kind: 'bulk',
        machineId,
        fingerprint: plan.fingerprint,
        action: action.type,
        mode: action.mode,
      })
      const preview = { ...plan.preview }
      const status =
        plan.validationIssues.length > 0 ? 'error' : !plan.willMutate ? 'unchanged' : 'changed'
      return {
        plan: { ...plan, fingerprint },
        status,
        code: plan.validationIssues[0]?.code,
        message: plan.validationIssues[0]?.message,
        preview,
      }
    }
    if (row.mode !== 'managed' && action.type !== 'remove-profile') {
      const plan = this.planMachine(machineId, {})
      const preview: MachineConfigurationPreviewDTO = {
        ...plan.preview,
        changed: false,
        validationIssues: [
          {
            field: 'mode',
            code: 'local_ownership',
            message:
              'Centralize this machine before applying centralized profile or override changes',
          },
        ],
      }
      return {
        plan: null,
        status: 'error',
        code: 'ownership_transition_required',
        message: 'Centralize this machine before applying centralized profile or override changes',
        preview,
      }
    }
    let input: MachineProposalInput
    if (action.type === 'assign-profile') {
      input = { profileId: action.profileId ?? null, expectedVersion: row.version }
    } else if (action.type === 'remove-profile') {
      if (row.mode === 'local') {
        const plan = this.planMachine(machineId, {})
        return { plan, status: 'unchanged', preview: plan.preview }
      }
      input = { profileId: null, expectedVersion: row.version }
    } else if (action.type === 'set-overrides') {
      input = {
        overrides: action.overrides,
        resetOverrides: action.resetOverrides,
        expectedVersion: row.version,
      }
    } else if (action.type === 'reset-overrides') {
      const fields = allOverrideFields(row.overrides as MonitoringConfigPatch)
      input = { resetOverrides: fields, expectedVersion: row.version }
    } else {
      input = {}
    }
    const plan = this.planMachine(machineId, input)
    const fingerprint = previewFingerprint({
      kind: 'bulk',
      machineId,
      fingerprint: plan.fingerprint,
      action: action.type,
      profileId: action.profileId ?? null,
      overrides: action.overrides ? patchFingerprintValue(action.overrides) : null,
      resetOverrides: action.resetOverrides ?? null,
    })
    const changedAction =
      plan.revisionNeeded ||
      plan.proposedProfileId !== row.profileId ||
      JSON.stringify(plan.proposedOverrides) !== JSON.stringify(row.overrides)
    const status =
      plan.validationIssues.length > 0 ? 'error' : changedAction ? 'changed' : 'unchanged'
    return {
      plan: { ...plan, fingerprint },
      status,
      code: plan.validationIssues[0]?.code,
      message: plan.validationIssues[0]?.message,
      preview: plan.preview,
    }
  }

  private bulkResults(machineIds: string[], action: BulkConfigurationAction) {
    const unique = [...new Set(machineIds)]
    if (unique.length === 0) {
      throw new AgentConfigurationError(400, 'invalid_selection', 'Select at least one machine')
    }
    if (unique.length > 200) {
      throw new AgentConfigurationError(
        400,
        'selection_too_large',
        'Bulk operations are limited to 200 machines',
      )
    }
    return unique.map((machineId) => ({
      machineId,
      ...this.planBulkMachine(machineId, action),
    }))
  }

  private bulkFingerprint(
    machineIds: string[],
    action: BulkConfigurationAction,
    entries: ReturnType<AgentConfigurationService['bulkResults']>,
  ): string {
    return previewFingerprint({
      kind: 'bulk',
      action: {
        type: action.type,
        profileId: action.profileId ?? null,
        overrides: action.overrides ? patchFingerprintValue(action.overrides) : null,
        resetOverrides: action.resetOverrides ?? null,
        mode: action.mode ?? null,
      },
      machines: entries.map((entry) => ({
        machineId: entry.machineId,
        fingerprint: entry.plan?.fingerprint ?? entry.code,
        status: entry.status,
        expectedVersion: this.rawState(entry.machineId)?.version ?? null,
      })),
      machineIds,
    })
  }

  previewBulk(input: {
    machineIds: string[]
    action: BulkConfigurationAction
    reason?: string
  }): BulkConfigurationPreviewDTO {
    this.validateBulkAction(input.action)
    const entries = this.bulkResults(input.machineIds, input.action)
    const fingerprint = this.bulkFingerprint(input.machineIds, input.action, entries)
    const machineIds = [...new Set(input.machineIds)]
    const issued = this.issuePreview(fingerprint, { kind: 'bulk', machineIds })
    const results = entries.map((entry) => ({
      machineId: entry.machineId,
      machineName: entry.preview.machineName,
      status: entry.status,
      code: entry.code,
      message: entry.message,
      preview: entry.preview,
    }))
    return {
      fingerprint,
      generatedAt: issued.generatedAt,
      expiresAt: issued.expiresAt,
      action: input.action,
      machineIds,
      results,
      summary: {
        total: results.length,
        changed: results.filter((item) => item.status === 'changed').length,
        unchanged: results.filter((item) => item.status === 'unchanged').length,
        skipped: results.filter((item) => item.status === 'skipped').length,
        errors: results.filter((item) => item.status === 'error').length,
        offline: results.filter((item) => !item.preview.online).length,
        unsupported: results.filter((item) => item.preview.unsupported).length,
        locallyRestricted: results.filter((item) => item.preview.locallyRestricted).length,
      },
    }
  }

  applyBulk(
    input: {
      machineIds: string[]
      action: BulkConfigurationAction
      previewFingerprint: string
      reason?: string
    },
    actor: ActorContext,
  ): BulkConfigurationApplyDTO {
    this.validateBulkAction(input.action)
    const entries = this.bulkResults(input.machineIds, input.action)
    const expected = this.bulkFingerprint(input.machineIds, input.action, entries)
    this.verifyPreviewIssued(
      input.previewFingerprint,
      expected,
      { kind: 'bulk', machineIds: [...new Set(input.machineIds)] },
      { required: true },
    )
    if (input.action.type === 'retry') {
      const results = entries.map((entry) => {
        if (entry.status !== 'changed') {
          return {
            machineId: entry.machineId,
            machineName: entry.preview.machineName,
            status: entry.status,
            code: entry.code,
            message: entry.message,
            preview: entry.preview,
          }
        }
        try {
          const retried = this.retryMachine(
            entry.machineId,
            {
              expectedVersion: this.rawState(entry.machineId)?.version,
              reason: input.reason,
            },
            actor,
          )
          return {
            machineId: entry.machineId,
            machineName: entry.preview.machineName,
            status: retried.changed ? ('changed' as const) : ('unchanged' as const),
            preview: entry.preview,
          }
        } catch (error) {
          return {
            machineId: entry.machineId,
            machineName: entry.preview.machineName,
            status: 'error' as const,
            code: error instanceof AgentConfigurationError ? error.code : 'retry_failed',
            message: error instanceof Error ? error.message : 'Retry failed',
            preview: entry.preview,
          }
        }
      })
      return this.bulkApplyResult(results)
    }
    const valid = entries.filter((entry) => entry.status === 'changed' && entry.plan)
    const changedIds: string[] = []
    const now = Date.now()
    this.sqlite.transaction(() => {
      for (const entry of valid) {
        const plan = entry.plan as MachinePlan
        const fresh = this.rawState(entry.machineId)
        if (!fresh) continue
        const values: Partial<typeof agentConfigurationMachines.$inferInsert> = {
          mode: plan.proposedMode,
          profileId: plan.proposedProfileId,
          overrides: plan.proposedOverrides,
          version: fresh.version + 1,
          updatedAt: now,
          updatedBy: actor.id,
        }
        if (plan.revisionNeeded && plan.newRevision !== null && plan.proposedDigest !== null) {
          values.desiredRevision = plan.newRevision
          values.desiredDigest = plan.proposedDigest
          values.desiredConfig = plan.proposedMode === 'managed' ? plan.proposedConfig : null
          values.deliveryStatus = plan.supports ? 'pending' : 'unsupported'
          values.retryCount = 0
          values.nextRetryAt = null
          values.lastFailureCode = null
          values.lastFailureRevision = null
          values.lastFailureAt = null
          this.db
            .insert(agentConfigurationRevisions)
            .values({
              machineId: entry.machineId,
              revision: plan.newRevision,
              generation: fresh.generation,
              mode: plan.proposedMode,
              digest: plan.proposedDigest,
              schemaVersion: MONITORING_CONFIG_SCHEMA_VERSION,
              effectiveConfig: plan.proposedMode === 'managed' ? plan.proposedConfig : null,
              previousRevision: fresh.desiredRevision > 0 ? fresh.desiredRevision : null,
              previousDigest: fresh.desiredDigest,
              source: 'bulk',
              action: `bulk.${input.action.type}`,
              actorType: actor.type ?? 'user',
              actorId: actor.id,
              profileId: plan.proposedProfileId,
              reason: input.reason?.trim() || null,
              createdAt: now,
            })
            .run()
          changedIds.push(entry.machineId)
        }
        this.db
          .update(agentConfigurationMachines)
          .set(values)
          .where(eq(agentConfigurationMachines.machineId, entry.machineId))
          .run()
      }
    })()
    for (const machineId of changedIds) {
      this.emitChange(
        machineId,
        'desired',
        'pending',
        this.rawState(machineId)?.desiredRevision ?? 0,
      )
      this.delivery.publishMachine(machineId, now)
    }
    const results = entries.map((entry) => ({
      machineId: entry.machineId,
      machineName: entry.preview.machineName,
      status: entry.status,
      code: entry.code,
      message: entry.message,
      preview: entry.preview,
    }))
    this.bus.emit('agent.configuration.summary.changed', { machineId: null })
    return this.bulkApplyResult(results)
  }

  private bulkApplyResult(
    results: BulkConfigurationApplyDTO['results'],
  ): BulkConfigurationApplyDTO {
    return {
      applied: true,
      summary: {
        total: results.length,
        changed: results.filter((item) => item.status === 'changed').length,
        unchanged: results.filter((item) => item.status === 'unchanged').length,
        skipped: results.filter((item) => item.status === 'skipped').length,
        errors: results.filter((item) => item.status === 'error').length,
      },
      results,
    }
  }

  listRevisions(
    machineId: string,
    input: { limit?: number; before?: number } = {},
  ): AgentConfigurationRevisionsDTO {
    this.requireMachine(machineId)
    const limit = Math.max(1, Math.min(input.limit ?? 25, 100))
    const conditions = [eq(agentConfigurationRevisions.machineId, machineId)]
    if (input.before !== undefined) {
      conditions.push(lt(agentConfigurationRevisions.revision, input.before))
    }
    const rows = this.db
      .select()
      .from(agentConfigurationRevisions)
      .where(and(...conditions))
      .orderBy(desc(agentConfigurationRevisions.revision))
      .limit(limit + 1)
      .all()
    const hasMore = rows.length > limit
    const items = rows.slice(0, limit).map(revisionDto)
    const totalRow = this.db
      .select({ count: sql<number>`count(*)` })
      .from(agentConfigurationRevisions)
      .where(eq(agentConfigurationRevisions.machineId, machineId))
      .get()
    return {
      items,
      limit,
      hasMore,
      nextBefore: hasMore ? (items[items.length - 1]?.revision ?? null) : null,
      total: Number(totalRow?.count ?? 0),
    }
  }

  getRevision(machineId: string, revision: number): AgentConfigurationRevisionDTO {
    this.requireMachine(machineId)
    const row = this.db
      .select()
      .from(agentConfigurationRevisions)
      .where(
        and(
          eq(agentConfigurationRevisions.machineId, machineId),
          eq(agentConfigurationRevisions.revision, revision),
        ),
      )
      .get()
    if (!row) {
      throw new AgentConfigurationError(
        404,
        'revision_not_found',
        'Configuration revision not found',
      )
    }
    return revisionDto(row)
  }

  pruneRevisions(maxPerMachine = 200): number {
    let deleted = 0
    const machineIds = this.db
      .select({ machineId: agentConfigurationMachines.machineId })
      .from(agentConfigurationMachines)
      .all()
    for (const { machineId } of machineIds) {
      const state = this.rawState(machineId)
      if (!state) continue
      const protectedRevisions = new Set<number>()
      if (state.desiredRevision > 0) protectedRevisions.add(state.desiredRevision)
      if (state.appliedRevision !== null) protectedRevisions.add(state.appliedRevision)
      if (state.lastFailureRevision !== null) protectedRevisions.add(state.lastFailureRevision)
      const rows = this.db
        .select({ revision: agentConfigurationRevisions.revision })
        .from(agentConfigurationRevisions)
        .where(eq(agentConfigurationRevisions.machineId, machineId))
        .orderBy(desc(agentConfigurationRevisions.revision))
        .all()
      const keep = new Set<number>()
      let kept = 0
      for (const row of rows) {
        if (kept < maxPerMachine || protectedRevisions.has(row.revision)) {
          keep.add(row.revision)
          kept += 1
        }
      }
      const remove = rows.filter((row) => !keep.has(row.revision)).map((row) => row.revision)
      const DELETE_CHUNK = 500
      for (let offset = 0; offset < remove.length; offset += DELETE_CHUNK) {
        const chunk = remove.slice(offset, offset + DELETE_CHUNK)
        if (chunk.length === 0) continue
        this.db
          .delete(agentConfigurationRevisions)
          .where(
            and(
              eq(agentConfigurationRevisions.machineId, machineId),
              inArray(agentConfigurationRevisions.revision, chunk),
            ),
          )
          .run()
        deleted += chunk.length
      }
    }
    return deleted
  }
}

interface LayerPlan {
  beforeConfig: MonitoringConfig
  beforeOrigins: Record<string, ConfigOrigin>
  proposedConfig: MonitoringConfig
  proposedDigest: string
  proposedOrigins: Record<string, ConfigOrigin>
}
