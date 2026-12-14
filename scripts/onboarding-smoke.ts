#!/usr/bin/env bun
/**
 * Onboarding smoke test.
 *
 * Exercises the advertised first-run commands against an isolated root:
 * setup is idempotent, generated secrets are preserved, migrations initialize
 * the database, demonstration data lives below its own directory and reset
 * never touches neighbouring files. Run it on a clean checkout together with
 * the dependency installation and (optionally) the Docker smoke test.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const sourceRoot = path.resolve(import.meta.dir, '..')
const root = mkdtempSync(path.join(tmpdir(), 'monitoring-onboarding-'))
const neighbours = path.join(root, 'not-demonstration-data.txt')

function run(command: string[], env: Record<string, string> = {}): void {
  const result = Bun.spawnSync(command, {
    cwd: sourceRoot,
    env: { ...process.env, ...env },
    stdout: 'inherit',
    stderr: 'inherit',
  })
  if (result.exitCode !== 0) throw new Error(`${command.join(' ')} exited ${result.exitCode}`)
}

function readEnv(file: string): Map<string, string> {
  const values = new Map<string, string>()
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
    if (match?.[1]) values.set(match[1], match[2] ?? '')
  }
  return values
}

try {
  writeFileSync(neighbours, 'keep me')

  run(['bun', 'run', 'scripts/setup.ts', '--non-interactive'], { SETUP_ROOT: root })
  const envPath = path.join(root, '.env')
  if (!existsSync(envPath)) throw new Error('setup did not create .env')
  const first = readEnv(envPath)
  for (const key of ['BETTER_AUTH_SECRET', 'MACHINE_TOKEN_PEPPER', 'ENCRYPTION_KEY']) {
    if ((first.get(key) ?? '').length < 32) throw new Error(`setup did not generate ${key}`)
  }
  const databasePath = path.resolve(root, first.get('DATABASE_PATH') ?? './data/monitoring.sqlite')
  if (!existsSync(databasePath)) throw new Error('setup did not initialize the database')
  console.log('setup from .env.example: ok')

  run(['bun', 'run', 'scripts/setup.ts', '--non-interactive'], { SETUP_ROOT: root })
  const second = readEnv(envPath)
  for (const key of [
    'BETTER_AUTH_SECRET',
    'MACHINE_TOKEN_PEPPER',
    'ENCRYPTION_KEY',
    'ADMIN_PASSWORD',
  ]) {
    if (first.get(key) !== second.get(key)) throw new Error(`setup regenerated ${key}`)
  }
  console.log('setup is idempotent and preserves secrets: ok')

  const demoEnv = { DEMO_ROOT: root }
  run(['bun', 'run', 'scripts/demo.ts', '--prepare'], demoEnv)
  const demoFile = path.join(root, '.demo', 'demo.env')
  if (!existsSync(demoFile)) throw new Error('demo did not create its isolated configuration')
  const demoFirst = readEnv(demoFile)
  const demoDatabase = path.resolve(root, demoFirst.get('DATABASE_PATH') ?? '')
  if (!demoDatabase.startsWith(path.join(root, '.demo') + path.sep)) {
    throw new Error('demo database escaped the .demo directory')
  }
  if (!existsSync(demoDatabase)) throw new Error('demo did not seed its database')
  if (demoFirst.get('DATABASE_PATH') === first.get('DATABASE_PATH')) {
    throw new Error('demo is using the development database')
  }
  if (!existsSync(path.join(root, '.env'))) throw new Error('demo removed the development .env')
  console.log('demonstration uses isolated configuration and database: ok')

  run(['bun', 'run', 'scripts/demo.ts', '--prepare'], demoEnv)
  const demoSecond = readEnv(demoFile)
  for (const key of [
    'BETTER_AUTH_SECRET',
    'MACHINE_TOKEN_PEPPER',
    'ENCRYPTION_KEY',
    'ADMIN_PASSWORD',
  ]) {
    if (demoFirst.get(key) !== demoSecond.get(key)) throw new Error(`demo regenerated ${key}`)
  }
  console.log('repeated demonstration preparation is idempotent: ok')

  run(['bun', 'run', 'scripts/demo.ts', '--reset', '--prepare'], demoEnv)
  if (readFileSync(neighbours, 'utf8') !== 'keep me') {
    throw new Error('demonstration reset removed a neighbouring file')
  }
  if (!existsSync(envPath)) throw new Error('demonstration reset removed development configuration')
  console.log('demonstration reset is confined to .demo: ok')

  // A child that fails must terminate the development command non-zero rather
  // than leaving Vite or the server orphaned. The invalid database parent makes
  // startup fail deterministically before binding a port.
  const broken = Bun.spawnSync(['bun', 'run', 'scripts/dev.ts'], {
    cwd: sourceRoot,
    env: {
      ...process.env,
      APP_PORT: 'not-a-port',
      PROVISIONING_ENABLED: 'false',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  if (broken.exitCode === 0) throw new Error('development startup ignored a failed server child')
  console.log('development startup exits when a child fails: ok')

  console.log(`onboarding smoke test passed (${path.basename(root)})`)
} finally {
  if (!process.env.KEEP_ONBOARDING_SMOKE) rmSync(root, { recursive: true, force: true })
  else console.log(`kept ${root}`)
}
