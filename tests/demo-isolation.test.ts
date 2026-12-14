import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const repoRoot = path.resolve(import.meta.dir, '..')

describe('demonstration isolation', () => {
  test('prepares a standalone database without touching the development installation', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'monitoring-demo-'))
    const developmentEnv = path.join(repoRoot, '.env')
    const developmentDb = path.join(repoRoot, 'data', 'monitoring.sqlite')
    const envBefore = existsSync(developmentEnv) ? readFileSync(developmentEnv, 'utf8') : null
    const dbMtimeBefore = existsSync(developmentDb) ? statSync(developmentDb).mtimeMs : null

    try {
      const result = Bun.spawnSync(['bun', 'scripts/demo.ts', '--prepare'], {
        cwd: repoRoot,
        env: { ...process.env, DEMO_ROOT: root },
        stdout: 'pipe',
        stderr: 'pipe',
      })
      expect(result.exitCode).toBe(0)

      const demoEnv = readFileSync(path.join(root, '.demo', 'demo.env'), 'utf8')
      expect(demoEnv).toContain('DEMO_MODE=true')
      expect(demoEnv).toContain('SIMULATOR_ENABLED=true')
      expect(demoEnv).toContain('SPEEDTEST_ENABLED=false')
      expect(demoEnv).toContain('PROVISIONING_ENABLED=false')
      expect(demoEnv).toContain(
        `DATABASE_PATH=${path.join(root, '.demo', 'data', 'monitoring.sqlite')}`,
      )

      const databasePath = path.join(root, '.demo', 'data', 'monitoring.sqlite')
      expect(existsSync(databasePath)).toBe(true)
      const database = new Database(databasePath, { readonly: true })
      try {
        const machines = database.query('select count(*) as count from machines').get() as {
          count: number
        }
        const telemetry = database
          .query('select count(*) as count from telemetry_snapshots')
          .get() as {
          count: number
        }
        const speedtests = database.query('select count(*) as count from speed_tests').get() as {
          count: number
        }
        expect(machines.count).toBeGreaterThanOrEqual(5)
        expect(telemetry.count).toBeGreaterThan(0)
        expect(speedtests.count).toBeGreaterThan(0)
      } finally {
        database.close()
      }

      expect(
        envBefore === null ? !existsSync(developmentEnv) : readFileSync(developmentEnv, 'utf8'),
      ).toBe(envBefore)
      expect(existsSync(developmentDb) ? statSync(developmentDb).mtimeMs : null).toBe(dbMtimeBefore)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 30_000)
})
