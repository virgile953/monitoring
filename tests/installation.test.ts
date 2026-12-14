import { describe, expect, test } from 'bun:test'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const repoRoot = path.resolve(import.meta.dir, '..')

function parseEnv(content: string): Map<string, string> {
  const values = new Map<string, string>()
  for (const line of content.split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
    if (match?.[1]) values.set(match[1], match[2]?.trim() ?? '')
  }
  return values
}

/**
 * Builds a minimal isolated copy of the repository. Setup and the migration CLI
 * are the only production files needed; node_modules is shared read-only.
 */
function createIsolatedRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'monitoring-setup-'))
  copyFileSync(path.join(repoRoot, '.env.example'), path.join(root, '.env.example'))
  cpSync(path.join(repoRoot, 'scripts', 'setup.ts'), path.join(root, 'scripts', 'setup.ts'))
  cpSync(path.join(repoRoot, 'packages', 'database'), path.join(root, 'packages', 'database'), {
    recursive: true,
  })
  symlinkSync(path.join(repoRoot, 'node_modules'), path.join(root, 'node_modules'), 'dir')
  return root
}

function runSetup(root: string): ReturnType<typeof Bun.spawnSync> {
  return Bun.spawnSync(['bun', 'scripts/setup.ts', '--non-interactive'], {
    cwd: root,
    env: { ...process.env, SETUP_ROOT: root },
    stdout: 'pipe',
    stderr: 'pipe',
  })
}

describe('installation smoke test', () => {
  test('setup is idempotent and preserves secrets, administrator and database', () => {
    const root = createIsolatedRoot()
    try {
      const first = runSetup(root)
      expect(first.exitCode).toBe(0)
      const envPath = path.join(root, '.env')
      expect(existsSync(envPath)).toBe(true)
      expect(statSync(envPath).mode & 0o777).toBe(0o600)

      const initial = readFileSync(envPath, 'utf8')
      const values = parseEnv(initial)
      for (const key of ['BETTER_AUTH_SECRET', 'MACHINE_TOKEN_PEPPER', 'ENCRYPTION_KEY']) {
        expect(values.get(key)?.length).toBeGreaterThanOrEqual(32)
      }
      expect(values.get('BETTER_AUTH_SECRET')).not.toBe(values.get('MACHINE_TOKEN_PEPPER'))
      expect(values.get('MACHINE_TOKEN_PEPPER')).not.toBe(values.get('ENCRYPTION_KEY'))
      expect(values.get('ADMIN_PASSWORD')?.length).toBeGreaterThanOrEqual(12)
      const databasePath = path.resolve(root, values.get('DATABASE_PATH') ?? '')
      expect(existsSync(databasePath)).toBe(true)
      expect(databasePath.startsWith(root)).toBe(true)

      const second = runSetup(root)
      expect(second.exitCode).toBe(0)
      expect(readFileSync(envPath, 'utf8')).toBe(initial)
      expect(parseEnv(readFileSync(envPath, 'utf8')).get('ADMIN_PASSWORD')).toBe(
        values.get('ADMIN_PASSWORD'),
      )
      expect(existsSync(databasePath)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('setup refuses to initialize a production configuration', () => {
    const root = createIsolatedRoot()
    try {
      const envPath = path.join(root, '.env')
      writeFileSync(envPath, 'NODE_ENV=production\nAPP_URL=https://monitor.example.com\n', {
        mode: 0o600,
      })
      const result = runSetup(root)
      expect(result.exitCode).not.toBe(0)
      expect(readFileSync(envPath, 'utf8')).toBe(
        'NODE_ENV=production\nAPP_URL=https://monitor.example.com\n',
      )
      expect(existsSync(path.join(root, 'data'))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
