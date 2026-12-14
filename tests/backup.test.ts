import { Database } from 'bun:sqlite'
import { afterEach, describe, expect, test } from 'bun:test'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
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

  test('protects backup file permissions and restores into a fresh database copy', async () => {
    context = createTestContext()
    const enrolled = enrollMachine(context)
    const backup = await context.services.backups.create('manual')
    expect(backup.status).toBe('verified')
    expect(statSync(context.services.config.backupsDir).mode & 0o777).toBe(0o700)
    expect(statSync(backup.path).mode & 0o777).toBe(0o600)

    const restoreDir = mkdtempSync(path.join(tmpdir(), 'monitoring-restore-'))
    try {
      const restoredPath = path.join(restoreDir, 'restored.sqlite')
      copyFileSync(backup.path, restoredPath)
      const restored = new Database(restoredPath)
      const integrity = restored.query('PRAGMA integrity_check').get() as {
        integrity_check: string
      }
      const machine = restored
        .query('SELECT id, hostname FROM machines WHERE id = ?')
        .get(enrolled.machineId) as {
        id: string
        hostname: string
      } | null
      const credentialCount = restored
        .query('SELECT count(*) AS count FROM machine_credentials')
        .get() as { count: number }
      restored.close()
      expect(integrity.integrity_check).toBe('ok')
      expect(machine).toEqual({ id: enrolled.machineId, hostname: 'test-host' })
      expect(credentialCount.count).toBe(1)
    } finally {
      rmSync(restoreDir, { recursive: true, force: true })
    }
  })

  test('prune leaves unrecognized files in the backup directory untouched', async () => {
    context = createTestContext()
    const unknownDir = path.join(context.services.config.backupsDir, 'notes')
    mkdirSync(unknownDir, { recursive: true })
    const unknownFile = path.join(context.services.config.backupsDir, 'unrecognized.sqlite')
    writeFileSync(unknownFile, 'not a managed backup')
    const unknownNested = path.join(unknownDir, 'readme.txt')
    writeFileSync(unknownNested, 'keep')
    context.services.backups.prune()
    expect(existsSync(unknownFile)).toBe(true)
    expect(existsSync(unknownNested)).toBe(true)
  })
})
