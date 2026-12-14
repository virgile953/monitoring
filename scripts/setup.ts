#!/usr/bin/env bun
/**
 * Idempotent local development setup.
 *
 * Creates .env from .env.example when missing, fills only empty development
 * secrets, creates local directories and applies database migrations. Existing
 * secrets, databases and administrator accounts are never overwritten.
 */
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

// SETUP_ROOT lets the installation smoke test run the script against an
// isolated copy of the repository. Normal users do not need to set it.
// Commands and templates still come from the source checkout.
const sourceRoot = path.resolve(import.meta.dir, '..')
const root = path.resolve(process.env.SETUP_ROOT ?? sourceRoot)
const envPath = path.join(root, '.env')
const examplePath = path.join(sourceRoot, '.env.example')
const args = new Set(process.argv.slice(2))

if (args.has('--help') || args.has('-h')) {
  console.log(`Usage: bun run setup [--with-demo] [--skip-demo] [--non-interactive]

Creates a local development configuration, generates missing secrets, creates
local directories and applies database migrations. Never overwrites existing
secrets, an existing database or an existing administrator account.

  --with-demo       Seed simulated machines after initializing the database.
  --skip-demo       Explicitly skip simulated data (the default).
  --non-interactive Do not print interactive hints. Safe in CI.
`)
  process.exit(0)
}

function fail(message: string): never {
  console.error(`setup: ${message}`)
  process.exit(1)
}

function parseEnv(content: string): Map<string, string> {
  const values = new Map<string, string>()
  for (const line of content.split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
    if (match?.[1]) values.set(match[1], match[2]?.trim() ?? '')
  }
  return values
}

function setValue(content: string, key: string, value: string, onlyWhenEmpty: boolean): string {
  const pattern = new RegExp(`^${key}=(.*)$`, 'm')
  const match = pattern.exec(content)
  if (match) {
    if (onlyWhenEmpty && (match[1] ?? '').trim() !== '') return content
    return content.replace(pattern, `${key}=${value}`)
  }
  const suffix = content.endsWith('\n') ? '' : '\n'
  return `${content}${suffix}${key}=${value}\n`
}

if (Bun.version.localeCompare('1.3.0', undefined, { numeric: true }) < 0) {
  fail(`Bun 1.3 or newer is required (found ${Bun.version})`)
}

if (!existsSync(examplePath)) fail('.env.example is missing from the repository root')

const existing = existsSync(envPath)
const parsedExisting = existing
  ? parseEnv(readFileSync(envPath, 'utf8'))
  : new Map<string, string>()
const nodeEnv = parsedExisting.get('NODE_ENV')
if (nodeEnv === 'production') {
  fail(
    'existing .env targets production; refusing to generate development secrets. ' +
      'Use .env.production.example and configure the deployment deliberately.',
  )
}

let content = existing ? readFileSync(envPath, 'utf8') : readFileSync(examplePath, 'utf8')
content = setValue(content, 'NODE_ENV', 'development', true)

const generated: string[] = []
const secrets: Array<[string, string]> = [
  ['BETTER_AUTH_SECRET', 'BETTER_AUTH_SECRET'],
  ['MACHINE_TOKEN_PEPPER', 'MACHINE_TOKEN_PEPPER'],
  ['ENCRYPTION_KEY', 'ENCRYPTION_KEY'],
]
for (const [key] of secrets) {
  const pattern = new RegExp(`^${key}=(.*)$`, 'm')
  const current = pattern.exec(content)?.[1]?.trim()
  if (!current) {
    content = setValue(content, key, randomBytes(48).toString('base64url'), false)
    generated.push(key)
  }
}

const databaseSetting =
  /^DATABASE_PATH=(.*)$/m.exec(content)?.[1]?.trim() || './data/monitoring.sqlite'
const databasePath = path.resolve(root, databaseSetting)
const databaseExists = existsSync(databasePath)

const adminEmail = /^ADMIN_EMAIL=(.*)$/m.exec(content)?.[1]?.trim() || 'admin@example.com'
let adminPassword = /^ADMIN_PASSWORD=(.*)$/m.exec(content)?.[1]?.trim() || ''
let generatedAdmin = false
if (!databaseExists && !adminPassword) {
  adminPassword = randomBytes(18).toString('base64url')
  content = setValue(content, 'ADMIN_EMAIL', adminEmail, false)
  content = setValue(content, 'ADMIN_PASSWORD', adminPassword, false)
  generatedAdmin = true
}

mkdirSync(path.dirname(envPath), { recursive: true })
writeFileSync(envPath, content, { mode: 0o600 })
try {
  chmodSync(envPath, 0o600)
} catch {
  // File systems without POSIX permissions are acceptable for local setup.
}

const values = parseEnv(content)
const dataDir = path.resolve(root, values.get('DATA_DIR') || './data')
const backupDir = path.resolve(root, values.get('BACKUP_DIR') || path.join(dataDir, 'backups'))
const artifactsDir = path.resolve(root, values.get('AGENT_ARTIFACTS_DIR') || './artifacts/agent')
for (const directory of [dataDir, backupDir, path.dirname(databasePath), artifactsDir]) {
  mkdirSync(directory, { recursive: true, mode: 0o750 })
}
if (!statSync(dataDir).isDirectory()) fail(`DATA_DIR is not a directory: ${dataDir}`)

const childEnv: Record<string, string> = { ...process.env } as Record<string, string>
for (const [key, value] of values) childEnv[key] = value

const migrate = Bun.spawnSync(
  [process.execPath, path.join(sourceRoot, 'packages/database/src/migrate-cli.ts')],
  {
    cwd: root,
    env: childEnv,
    stdout: 'inherit',
    stderr: 'inherit',
  },
)
if (migrate.exitCode !== 0) fail('database migrations failed; see the error above')

if (args.has('--with-demo')) {
  childEnv.SIMULATOR_ENABLED = 'true'
  const seed = Bun.spawnSync(
    [process.execPath, path.join(sourceRoot, 'scripts/seed-simulator.ts')],
    {
      cwd: root,
      env: childEnv,
      stdout: 'inherit',
      stderr: 'inherit',
    },
  )
  if (seed.exitCode !== 0) fail('simulated data seeding failed; see the error above')
}

const appUrl = values.get('APP_URL') || 'http://127.0.0.1:3000'
const webUrl = (() => {
  try {
    const url = new URL(appUrl)
    if (url.port === '3000') url.port = '5173'
    return url.toString().replace(/\/$/, '')
  } catch {
    return 'http://127.0.0.1:5173'
  }
})()
console.log('')
console.log('Development setup complete.')
console.log(`  Configuration: ${envPath}`)
console.log(`  Database:      ${databasePath}`)
console.log(`  Dashboard URL: ${webUrl} (Vite dev server)`)
console.log(`  API URL:       ${appUrl}`)
console.log(`  Agent URL:     ${values.get('AGENT_PUBLIC_URL') || 'http://127.0.0.1:3001'}`)
if (generated.length > 0) console.log(`  Generated:     ${generated.join(', ')}`)
if (generatedAdmin) {
  console.log('')
  console.log('Initial administrator (created on first server start):')
  console.log(`  Email:    ${adminEmail}`)
  console.log(`  Password: ${adminPassword}`)
  console.log('  The password is stored in .env; change it after signing in.')
}
console.log('')
console.log('Next:')
console.log('  bun run dev              # API + Vite')
console.log('  bun run agent:build      # build signed agent artifacts')
console.log('  bun run setup --with-demo # optional simulated fleet')
if (databaseExists) {
  console.log('')
  console.log('An existing database was detected; migrations were applied without resetting it.')
}
