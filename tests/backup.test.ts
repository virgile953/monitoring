import { Database } from 'bun:sqlite'
import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { createTestContext, enrollMachine, type TestContext } from './helpers.ts'

describe('database backups', () => {
  let context: TestContext
  afterEach(() => context?.close())

  test('creates an integrity-checked consistent backup with inventory', async () => {
    context = createTestContext()
    const enrolled = enrollMachine(context)
    const backup = await context.services.backups.create('manual')
    expect(backup.status).toBe('verified')
    expect(backup.checksum?.length).toBe(64)
    expect(existsSync(backup.path)).toBe(true)
    const restored = new Database(backup.path, { readonly: true })
    const row = restored.query('SELECT id FROM machines WHERE id = ?').get(enrolled.machineId) as {
      id: string
    } | null
    const integrity = restored.query('PRAGMA integrity_check').get() as { integrity_check: string }
    restored.close()
    expect(row?.id).toBe(enrolled.machineId)
    expect(integrity.integrity_check).toBe('ok')
  })
})
