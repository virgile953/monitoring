import type { AppDatabase } from '@monitoring/database'
import { appSettings } from '@monitoring/database'
import type { AppSettingsDTO } from '@monitoring/protocol'
import { DEFAULT_SPEEDTEST_SETTINGS } from '@monitoring/protocol'
import { eq } from 'drizzle-orm'

export const DEFAULT_SETTINGS: AppSettingsDTO = {
  general: {
    instanceName: 'Infrastructure Monitoring',
    publicUrl: 'https://monitoring.vbarbera.com',
    defaultTimezone: 'UTC',
    dashboardPublic: false,
  },
  monitoring: {
    unreachableAfterSeconds: 20,
    offlineAfterSeconds: 60,
    incidentGraceSeconds: 300,
    agentOutdatedAfterDays: 30,
    simulatorEnabled: false,
  },
  retention: {
    rawHours: 24,
    oneMinuteDays: 30,
    fifteenMinuteDays: 90,
    hourlyDays: 365,
    availabilityEventDays: 365,
    monitorCheckDays: 90,
  },
  authentication: {
    twoFactorRequiredForAdmins: false,
    sessionExpiryDays: 7,
  },
  speedtest: DEFAULT_SPEEDTEST_SETTINGS,
}

type Section = keyof AppSettingsDTO

function rowValue<T>(db: AppDatabase, key: string, fallback: T): T {
  const row = db.select().from(appSettings).where(eq(appSettings.key, key)).get()
  if (!row) return fallback
  return row.value as T
}

export function getSettings(db: AppDatabase): AppSettingsDTO {
  const storedSpeedtest = rowValue<Partial<AppSettingsDTO['speedtest']>>(db, 'speedtest', {})
  return {
    general: { ...DEFAULT_SETTINGS.general, ...rowValue(db, 'general', {}) },
    monitoring: { ...DEFAULT_SETTINGS.monitoring, ...rowValue(db, 'monitoring', {}) },
    retention: { ...DEFAULT_SETTINGS.retention, ...rowValue(db, 'retention', {}) },
    authentication: { ...DEFAULT_SETTINGS.authentication, ...rowValue(db, 'authentication', {}) },
    speedtest: {
      ...DEFAULT_SETTINGS.speedtest,
      ...storedSpeedtest,
      retry: {
        ...DEFAULT_SETTINGS.speedtest.retry,
        ...(storedSpeedtest.retry ?? {}),
      },
    },
  }
}

export function getSettingsSection<S extends Section>(
  db: AppDatabase,
  section: S,
): AppSettingsDTO[S] {
  return getSettings(db)[section]
}

export function saveSettingsSection<S extends Section>(
  db: AppDatabase,
  section: S,
  value: AppSettingsDTO[S],
  updatedBy: string | null,
): AppSettingsDTO[S] {
  const merged = { ...DEFAULT_SETTINGS[section], ...value }
  db.insert(appSettings)
    .values({ key: section, value: merged, updatedAt: Date.now(), updatedBy })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { value: merged, updatedAt: Date.now(), updatedBy },
    })
    .run()
  return merged as AppSettingsDTO[S]
}

export function saveSettings(
  db: AppDatabase,
  settings: AppSettingsDTO,
  updatedBy: string | null,
): void {
  for (const section of Object.keys(settings) as Section[]) {
    saveSettingsSection(db, section, settings[section], updatedBy)
  }
}

export function seedSettings(db: AppDatabase): void {
  for (const section of Object.keys(DEFAULT_SETTINGS) as Section[]) {
    const exists = db.select().from(appSettings).where(eq(appSettings.key, section)).get()
    if (!exists) {
      db.insert(appSettings).values({ key: section, value: DEFAULT_SETTINGS[section] }).run()
    }
  }
}
