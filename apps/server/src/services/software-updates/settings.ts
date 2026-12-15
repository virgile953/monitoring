import type { AppDatabase } from '@monitoring/database'
import { softwareUpdateSettings } from '@monitoring/database'
import type { SoftwareUpdateSettingsDTO, UpdateSettingsPatch } from '@monitoring/protocol'
import { eq } from 'drizzle-orm'
import type { AppConfig } from '../../config.ts'
import type { Logger } from '../../logger.ts'
import { SoftwareUpdateError } from './errors.ts'

type SettingsRow = typeof softwareUpdateSettings.$inferSelect

const CHANNELS = new Set(['stable', 'beta'])
const SOURCES = new Set(['local', 'http', 'official'])

export interface EffectiveSettings {
  row: SettingsRow
  activeSource: 'local' | 'http' | 'official'
  sourceUrl: string | null
  sourceName: string
  offline: boolean
  effectiveSource: 'local' | 'http' | 'official' | 'offline'
  environmentOverrides: string[]
  officialSourceAvailable: boolean
}

export class SoftwareUpdateSettingsService {
  constructor(
    private readonly db: AppDatabase,
    private readonly config: AppConfig,
    private readonly logger: Logger,
  ) {}

  ensureRow(): SettingsRow {
    const existing = this.db
      .select()
      .from(softwareUpdateSettings)
      .where(eq(softwareUpdateSettings.id, 'default'))
      .get()
    if (existing) return existing
    const now = Date.now()
    const officialDefault = Boolean(
      this.config.officialUpdateSourceUrl && this.config.releaseCatalogPublicKey,
    )
    const intervalMs = 360 * 60_000
    const row: SettingsRow = {
      id: 'default',
      enabled: true,
      offline: false,
      activeSource: officialDefault ? 'official' : 'local',
      sourceUrl: null,
      sourceName: officialDefault ? 'Official project release source' : 'Local operator artifacts',
      serverChannel: 'stable',
      agentChannel: 'stable',
      automaticChecks: officialDefault,
      checkIntervalMinutes: 360,
      automaticDownload: false,
      cacheRetention: 3,
      version: 1,
      lastAttemptAt: null,
      lastSuccessAt: null,
      lastError: null,
      nextCheckAt: officialDefault ? now + intervalMs + (now % 300_000) : null,
      updatedAt: now,
    }
    this.db.insert(softwareUpdateSettings).values(row).run()
    return row
  }

  effective(): EffectiveSettings {
    const row = this.ensureRow()
    const overrides: string[] = []
    if (this.config.updateSourceUrl) overrides.push('UPDATE_SOURCE_URL')
    if (this.config.updateOffline) overrides.push('UPDATE_OFFLINE')
    let activeSource = row.activeSource as 'local' | 'http' | 'official'
    let sourceUrl = row.sourceUrl
    let sourceName = row.sourceName
    if (this.config.updateSourceUrl) {
      activeSource = 'http'
      sourceUrl = this.config.updateSourceUrl
      sourceName = this.config.updateSourceName ?? new URL(this.config.updateSourceUrl).hostname
    }
    if (activeSource === 'official') {
      sourceUrl = this.config.officialUpdateSourceUrl ?? null
      if (sourceUrl) {
        sourceName =
          sourceName === 'Local operator artifacts' ? 'Official project release source' : sourceName
      }
    }
    const offline = this.config.updateOffline || row.offline
    const effectiveSource: EffectiveSettings['effectiveSource'] =
      offline && activeSource !== 'local' ? 'offline' : activeSource
    return {
      row,
      activeSource,
      sourceUrl,
      sourceName,
      offline,
      effectiveSource,
      environmentOverrides: overrides,
      officialSourceAvailable: Boolean(
        this.config.officialUpdateSourceUrl && this.config.releaseCatalogPublicKey,
      ),
    }
  }

  dto(): SoftwareUpdateSettingsDTO {
    const effective = this.effective()
    const row = effective.row
    return {
      enabled: row.enabled,
      offline: effective.offline,
      activeSource: effective.activeSource,
      sourceName: effective.sourceName,
      sourceUrl: effective.sourceUrl,
      serverChannel: row.serverChannel as 'stable' | 'beta',
      agentChannel: row.agentChannel as 'stable' | 'beta',
      automaticChecks: row.automaticChecks,
      checkIntervalMinutes: row.checkIntervalMinutes,
      automaticDownload: row.automaticDownload,
      cacheRetention: row.cacheRetention,
      version: row.version,
      lastAttemptAt: row.lastAttemptAt,
      lastSuccessAt: row.lastSuccessAt,
      lastError: row.lastError,
      nextCheckAt: row.nextCheckAt,
      updatedAt: row.updatedAt,
      effectiveSource: effective.effectiveSource,
      officialSourceAvailable: effective.officialSourceAvailable,
      trustedCatalogKeyConfigured: Boolean(this.config.releaseCatalogPublicKey),
      environmentOverrides: effective.environmentOverrides,
      demoMode: this.config.demoMode,
      automaticServerReplacementSupported: false,
      automaticAgentInstallDisabledByDefault: true,
      officialDistributionIdentity: this.config.officialDistribution?.identity ?? null,
      officialCatalogUrl:
        this.config.officialDistribution?.catalogUrl ?? this.config.officialUpdateSourceUrl ?? null,
      trustedCatalogKeyIds: this.config.officialDistribution?.keyIds ?? [],
      discoveryStale: discoverIsStale(row),
    }
  }

  update(input: UpdateSettingsPatch): SoftwareUpdateSettingsDTO {
    const current = this.ensureRow()
    if (input.expectedVersion !== current.version) {
      throw new SoftwareUpdateError(
        'version_conflict',
        `Update settings changed concurrently (expected version ${input.expectedVersion}, current version ${current.version}). Reload and review your changes.`,
        409,
      )
    }
    const next = { ...current }
    if (input.enabled !== undefined) next.enabled = input.enabled
    if (input.offline !== undefined) next.offline = input.offline
    if (input.activeSource !== undefined) {
      if (!SOURCES.has(input.activeSource)) {
        throw new SoftwareUpdateError(
          'invalid_source',
          `Unknown release source "${String(input.activeSource)}". Supported sources: local, http, official.`,
          422,
        )
      }
      next.activeSource = input.activeSource
    }
    if (input.sourceUrl !== undefined) {
      const trimmed = input.sourceUrl?.trim() ?? ''
      next.sourceUrl = trimmed ? trimmed : null
    }
    if (input.sourceName !== undefined) {
      const trimmed = input.sourceName.trim()
      if (!trimmed || trimmed.length > 120) {
        throw new SoftwareUpdateError(
          'invalid_source_name',
          'Source name must be between 1 and 120 characters',
          422,
        )
      }
      next.sourceName = trimmed
    }
    if (input.serverChannel !== undefined) {
      if (!CHANNELS.has(input.serverChannel)) {
        throw new SoftwareUpdateError(
          'invalid_channel',
          `Unknown server release channel "${String(input.serverChannel)}". Supported channels: stable, beta.`,
          422,
        )
      }
      next.serverChannel = input.serverChannel
    }
    if (input.agentChannel !== undefined) {
      if (!CHANNELS.has(input.agentChannel)) {
        throw new SoftwareUpdateError(
          'invalid_channel',
          `Unknown agent release channel "${String(input.agentChannel)}". Supported channels: stable, beta.`,
          422,
        )
      }
      next.agentChannel = input.agentChannel
    }
    if (input.automaticChecks !== undefined) next.automaticChecks = input.automaticChecks
    if (input.checkIntervalMinutes !== undefined) {
      if (
        !Number.isInteger(input.checkIntervalMinutes) ||
        input.checkIntervalMinutes < 5 ||
        input.checkIntervalMinutes > 10_080
      ) {
        throw new SoftwareUpdateError(
          'invalid_interval',
          'Check interval must be between 5 and 10080 minutes',
          422,
        )
      }
      next.checkIntervalMinutes = input.checkIntervalMinutes
    }
    if (input.automaticDownload !== undefined) next.automaticDownload = input.automaticDownload
    if (input.cacheRetention !== undefined) {
      if (
        !Number.isInteger(input.cacheRetention) ||
        input.cacheRetention < 1 ||
        input.cacheRetention > 20
      ) {
        throw new SoftwareUpdateError(
          'invalid_retention',
          'Cache retention must be between 1 and 20 releases per component and architecture',
          422,
        )
      }
      next.cacheRetention = input.cacheRetention
    }

    if (next.activeSource === 'http') {
      if (!next.sourceUrl) {
        throw new SoftwareUpdateError(
          'source_url_required',
          'A signed HTTP release catalog URL is required for the configured source',
          422,
        )
      }
      let url: URL
      try {
        url = new URL(next.sourceUrl)
      } catch {
        throw new SoftwareUpdateError(
          'invalid_source_url',
          'Release source URL must be an absolute http(s) URL',
          422,
        )
      }
      if (url.protocol !== 'https:' && url.protocol !== 'http:') {
        throw new SoftwareUpdateError(
          'invalid_source_url',
          'Release source URL must use http or https',
          422,
        )
      }
      if (url.username || url.password) {
        throw new SoftwareUpdateError(
          'invalid_source_url',
          'Release source URLs must not embed credentials',
          422,
        )
      }
      if (
        url.protocol === 'http:' &&
        this.config.isProduction &&
        !this.config.updateAllowInsecureHttp
      ) {
        throw new SoftwareUpdateError(
          'insecure_source_url',
          'Release source URL must use https in production',
          422,
        )
      }
    }
    if (
      next.activeSource === 'official' &&
      (!this.config.officialUpdateSourceUrl || !this.config.releaseCatalogPublicKey)
    ) {
      throw new SoftwareUpdateError(
        'official_source_unavailable',
        'No official release source is configured. This installation has no official distribution configuration embedded; use an official release build, configure OFFICIAL_RELEASE_SOURCE_URL and a trusted public key, or select a custom signed source.',
        422,
      )
    }
    const now = Date.now()
    const intervalMs = next.checkIntervalMinutes * 60_000
    const nextCheckAt = next.automaticChecks && next.enabled ? now + intervalMs : null
    const updated = this.db
      .update(softwareUpdateSettings)
      .set({
        enabled: next.enabled,
        offline: next.offline,
        activeSource: next.activeSource,
        sourceUrl: next.sourceUrl,
        sourceName: next.sourceName,
        serverChannel: next.serverChannel,
        agentChannel: next.agentChannel,
        automaticChecks: next.automaticChecks,
        checkIntervalMinutes: next.checkIntervalMinutes,
        automaticDownload: next.automaticDownload,
        cacheRetention: next.cacheRetention,
        version: current.version + 1,
        nextCheckAt,
        updatedAt: now,
      })
      .where(eq(softwareUpdateSettings.id, 'default'))
      .returning()
      .get()
    if (!updated)
      throw new SoftwareUpdateError('settings_missing', 'Update settings not found', 404)
    this.logger.info('software_updates.settings_updated', {
      version: updated.version,
      activeSource: updated.activeSource,
      offline: updated.offline,
      serverChannel: updated.serverChannel,
      agentChannel: updated.agentChannel,
    })
    return this.dto()
  }

  recordAttempt(at: number): void {
    const row = this.ensureRow()
    this.db
      .update(softwareUpdateSettings)
      .set({ lastAttemptAt: at, updatedAt: at })
      .where(eq(softwareUpdateSettings.id, 'default'))
      .run()
    void row
  }

  recordSuccess(at: number): void {
    const row = this.ensureRow()
    const nextCheckAt =
      row.automaticChecks && row.enabled ? at + row.checkIntervalMinutes * 60_000 : null
    this.db
      .update(softwareUpdateSettings)
      .set({
        lastSuccessAt: at,
        lastError: null,
        nextCheckAt,
        updatedAt: at,
      })
      .where(eq(softwareUpdateSettings.id, 'default'))
      .run()
  }

  recordFailure(at: number, message: string, retryDelayMs?: number): void {
    const row = this.ensureRow()
    const baseInterval = row.checkIntervalMinutes * 60_000
    const nextCheckAt =
      row.automaticChecks && row.enabled
        ? at + Math.min(24 * 60 * 60_000, Math.max(30_000, retryDelayMs ?? baseInterval))
        : null
    this.db
      .update(softwareUpdateSettings)
      .set({
        lastError: message.slice(0, 500),
        nextCheckAt,
        updatedAt: at,
      })
      .where(eq(softwareUpdateSettings.id, 'default'))
      .run()
  }
}

function discoverIsStale(row: SettingsRow): boolean {
  if (!row.lastSuccessAt) return false
  const interval = Math.max(row.checkIntervalMinutes, 5) * 60_000
  return Date.now() - row.lastSuccessAt > interval * 2
}
