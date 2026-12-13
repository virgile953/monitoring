import { afterEach, describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import {
  createDefaultSettings,
  DEFAULT_SETTINGS,
  getSettings,
  seedSettings,
} from '../apps/server/src/settings.ts'
import { appSettings } from '../packages/database/src/index.ts'
import { createTestContext, type TestContext } from './helpers.ts'

describe('installation settings defaults', () => {
  let context: TestContext
  afterEach(() => context?.close())

  test('derives the public URL from validated configuration', () => {
    const defaults = createDefaultSettings({ publicUrl: 'https://monitor.example.com' })
    expect(defaults.general.publicUrl).toBe('https://monitor.example.com')
    expect(DEFAULT_SETTINGS.general.publicUrl).toBe('http://127.0.0.1:3000')
    expect(defaults.general.instanceName).toBe(DEFAULT_SETTINGS.general.instanceName)
  })

  test('a fresh database is seeded with the configured URL', () => {
    context = createTestContext()
    const settings = getSettings(context.runtime.db)
    expect(settings.general.publicUrl).toBe('http://localhost:3000')
  })

  test('re-seeding never overwrites an explicitly configured value', () => {
    context = createTestContext()
    const db = context.runtime.db
    const current = getSettings(db)
    db.update(appSettings)
      .set({ value: { ...current.general, publicUrl: 'https://custom.example.com' } })
      .where(eq(appSettings.key, 'general'))
      .run()

    seedSettings(db, createDefaultSettings({ publicUrl: 'https://other.example.com' }))

    expect(getSettings(db).general.publicUrl).toBe('https://custom.example.com')
  })
})
