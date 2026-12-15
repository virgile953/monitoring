import { Database } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'
import { generateKeyPairSync } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  loadCoordinatorPolicy,
  nativeAdapter,
  prepareCoordinatorRelease,
} from '../apps/server/src/services/server-updates/native.ts'
import type { ReleaseCatalogEntry, ReleaseCatalogPayload } from '../packages/shared/src/releases.ts'
import {
  publicKeyFromPrivate,
  sha256File,
  signPayload,
  verifyPayloadSignature,
} from '../scripts/lib/release.ts'
import { mergeReleaseCatalog } from '../scripts/lib/release-catalog.ts'
import { validateReleaseNotes } from '../scripts/lib/release-notes.ts'
import { nextVersion } from '../scripts/lib/release-prepare.ts'
import { createTestContext } from './helpers.ts'

const cleanup: Array<() => void> = []
afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) {
    try {
      fn()
    } catch {}
  }
})

test('release notes reject unresolved drafts and missing guidance', () => {
  expect(
    validateReleaseNotes(
      'server',
      '0.2.1',
      '<!-- RELEASE_NOTES_DRAFT: edit before publishing -->\nTODO',
    ).valid,
  ).toBe(false)
  expect(
    validateReleaseNotes('agent', '0.6.4', '## Added\nA small feature that is long enough.').valid,
  ).toBe(false)
  expect(
    validateReleaseNotes(
      'agent',
      '0.6.4',
      '## Added\n- Improve agent reconnect handling for slower networks.\n\n## Upgrade instructions\nDownload and verify the agent artifact, then deploy it through the existing rollout workflow.',
    ).valid,
  ).toBe(true)
})

test('independent component version progression', () => {
  expect(nextVersion('0.2.0', 'patch')).toBe('0.2.1')
  expect(nextVersion('0.2.0', 'minor')).toBe('0.3.0')
  expect(nextVersion('0.2.0', 'major')).toBe('1.0.0')
  expect(nextVersion('0.2.0', '0.4.0-beta.1')).toBe('0.4.0-beta.1')
  expect(() => nextVersion('0.2.0', 'not-a-version')).toThrow()
  expect(() => nextVersion('0.2.0', '1.2')).toThrow()
})

test('catalog merge preserves other components, rejects mutation and increments generation', () => {
  const { privateKey } = generateKeyPairSync('ed25519')
  const key = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const publicKey = publicKeyFromPrivate(key)
  const artifact = (component: string, version: string, checksum: string) => ({
    id: `${component}-${version}`,
    name: `${component}-${version}.tar.gz`,
    platform: 'linux' as const,
    architecture: 'amd64' as const,
    checksum,
    sizeBytes: 100,
  })
  const serverEntry = (checksum: string): ReleaseCatalogEntry => ({
    component: 'server',
    version: '0.2.1',
    channel: 'stable',
    releaseId: 'server-0.2.1-abcdef123456',
    publishedAt: Date.now(),
    sourceRevision: 'abcdef123456',
    notes: 'Server release notes.',
    platforms: ['linux'],
    architectures: ['amd64'],
    artifacts: [artifact('server', '0.2.1', checksum)],
    minimumServerVersion: '0.2.1',
    protocolRange: null,
    databaseMigration: '0011_software_updates',
    upgradeNotes: 'Upgrade guidance.',
    rollbackNotes: 'Rollback guidance.',
  })
  const agentEntry: ReleaseCatalogEntry = {
    ...serverEntry('c'.repeat(64)),
    component: 'agent',
    version: '0.6.4',
    releaseId: 'agent-0.6.4-abcdef123456',
    artifacts: [artifact('agent', '0.6.4', 'c'.repeat(64))],
    protocolRange: { minimum: 1, maximum: 1 },
  }
  const server = mergeReleaseCatalog({ entries: [serverEntry('a'.repeat(64))], signingKey: key })
  expect(server.payload.generation).toBe(1)
  expect(verifyPayloadSignature(server.payload, server.signature, publicKey)).toBe(true)
  const merged = mergeReleaseCatalog({
    existing: server,
    entries: [agentEntry],
    signingKey: key,
    containerImages: undefined,
  })
  expect(merged.payload.releases.map((entry) => `${entry.component}@${entry.version}`)).toEqual([
    'agent@0.6.4',
    'server@0.2.1',
  ])
  expect(merged.payload.generation).toBe(2)
  expect(merged.payload.previousGenerationSha256).toBeTruthy()
  expect(
    merged.payload.releases.every((entry) =>
      entry.artifacts.every((item) =>
        item.url?.startsWith('https://github.com/virgile953/rackonte/releases/download/'),
      ),
    ),
  ).toBe(true)
  expect(() =>
    mergeReleaseCatalog({
      existing: server,
      entries: [serverEntry('b'.repeat(64))],
      signingKey: key,
    }),
  ).toThrow(/immutable release/)
  expect(() =>
    mergeReleaseCatalog({
      existing: merged,
      entries: [{ ...agentEntry, version: '0.6.3', releaseId: 'agent-0.6.3-old' }],
      signingKey: key,
    }),
  ).toThrow(/version regression/)
})

test('coordinator independently prepares and verifies a dashboard-approved release', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rackonte-prepare-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, 'opt')
  const state = join(dir, 'state')
  const inbox = join(dir, 'inbox')
  const databasePath = join(dir, 'monitoring.sqlite')
  const current = join(root, 'releases', '0.2.0')
  mkdirSync(inbox, { recursive: true })
  mkdirSync(state, { recursive: true })
  mkdirSync(join(current, 'apps/server/dist'), { recursive: true })
  mkdirSync(join(current, 'apps/web/dist'), { recursive: true })
  mkdirSync(join(current, 'packages/database'), { recursive: true })
  cpSync(
    join(import.meta.dir, '..', 'packages/database/migrations'),
    join(current, 'packages/database/migrations'),
    { recursive: true },
  )
  writeFileSync(join(current, 'apps/server/dist/index.js'), '')
  writeFileSync(join(current, 'apps/web/dist/index.html'), '<html></html>')
  writeFileSync(join(current, 'RELEASE.json'), JSON.stringify({ version: '0.2.0' }))
  writeFileSync(
    join(current, 'version.json'),
    JSON.stringify({
      server: '0.2.0',
      agentProtocol: 1,
      databaseMigration: '0011_software_updates',
    }),
  )
  mkdirSync(join(root, 'releases'), { recursive: true })
  symlinkSync(current, join(root, 'current'))
  const journal = JSON.parse(
    readFileSync(join(current, 'packages/database/migrations/meta/_journal.json'), 'utf8'),
  ) as { entries: Array<{ when: number }> }
  const db = new Database(databasePath)
  db.exec(`
    CREATE TABLE user (id TEXT PRIMARY KEY, role TEXT, banned INTEGER DEFAULT 0);
    CREATE TABLE provisioning_jobs (status TEXT);
    CREATE TABLE rollouts (status TEXT);
    CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT, created_at INTEGER);
  `)
  db.query('INSERT INTO user (id, role) VALUES (?, ?)').run('admin', 'admin')
  for (const entry of journal.entries) {
    db.query('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)').run(
      'h',
      entry.when,
    )
  }
  db.close()
  const { privateKey } = generateKeyPairSync('ed25519')
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const publicPem = publicKeyFromPrivate(privatePem)
  writeFileSync(join(inbox, 'public.pem'), publicPem)
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64'
  const sourceParent = join(dir, 'source')
  const top = 'monitoring-server-linux-amd64'
  const next = join(sourceParent, top)
  mkdirSync(join(next, 'apps/server/dist'), { recursive: true })
  mkdirSync(join(next, 'apps/web/dist'), { recursive: true })
  mkdirSync(join(next, 'packages/database'), { recursive: true })
  cpSync(
    join(import.meta.dir, '..', 'packages/database/migrations'),
    join(next, 'packages/database/migrations'),
    { recursive: true },
  )
  writeFileSync(join(next, 'apps/server/dist/index.js'), '// 0.2.1')
  writeFileSync(join(next, 'apps/web/dist/index.html'), '<html>0.2.1</html>')
  writeFileSync(join(next, 'RELEASE.json'), JSON.stringify({ version: '0.2.1' }))
  writeFileSync(
    join(next, 'version.json'),
    JSON.stringify({
      server: '0.2.1',
      agentProtocol: 1,
      databaseMigration: '0011_software_updates',
    }),
  )
  const archivePath = join(dir, 'monitoring-server-linux-amd64.tar.gz')
  const tar = Bun.spawnSync(['tar', '-czf', archivePath, '-C', sourceParent, top])
  expect(tar.success).toBe(true)
  const checksum = await sha256File(archivePath)
  const archiveBytes = readFileSync(archivePath)
  const entry: ReleaseCatalogEntry = {
    component: 'server',
    version: '0.2.1',
    channel: 'stable',
    releaseId: 'server-0.2.1-abcdef123456',
    publishedAt: Date.now(),
    sourceRevision: 'abcdef123456',
    notes: 'Server release notes for coordinator staging.',
    platforms: ['linux'],
    architectures: [arch],
    artifacts: [
      {
        id: 'server-0.2.1',
        name: 'monitoring-server-linux-amd64.tar.gz',
        platform: 'linux',
        architecture: arch,
        checksum,
        sizeBytes: archiveBytes.byteLength,
        url: '',
      },
    ],
    minimumServerVersion: '0.2.1',
    protocolRange: null,
    databaseMigration: '0011_software_updates',
    upgradeNotes: 'Back up the database before upgrading.',
    rollbackNotes: 'Restore the verified backup if migration fails.',
  }
  let baseUrl = ''
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === '/archive.tar.gz') {
        return new Response(archiveBytes, { headers: { 'content-type': 'application/gzip' } })
      }
      if (url.pathname === '/catalog.json') {
        const finalEntry = {
          ...entry,
          artifacts: [{ ...entry.artifacts[0]!, url: `${baseUrl}/archive.tar.gz` }],
        }
        const payload: ReleaseCatalogPayload = {
          schemaVersion: 1,
          generatedAt: Date.now(),
          releases: [finalEntry],
        }
        return Response.json({
          schemaVersion: 1,
          payload,
          signature: signPayload(payload, privatePem),
        })
      }
      return new Response(null, { status: 404 })
    },
  })
  cleanup.push(() => server.stop(true))
  baseUrl = `http://127.0.0.1:${server.port}`
  writeFileSync(
    join(inbox, 'policy.json'),
    JSON.stringify({
      schemaVersion: 1,
      mode: 'dashboard-approved',
      allowedChannels: ['stable'],
      catalogUrl: `${baseUrl}/catalog.json`,
      allowInsecureHttp: true,
      trustedKeyFiles: ['public.pem'],
    }),
  )
  expect(loadCoordinatorPolicy(inbox)?.mode).toBe('dashboard-approved')
  const plan = await prepareCoordinatorRelease({
    root,
    state,
    source: databasePath,
    inbox,
    request: {
      operation: 'prepare',
      releaseId: entry.releaseId,
      version: '0.2.1',
      digest: checksum,
      architecture: arch,
      actor: 'admin',
    },
  })
  expect(plan.from).toBe('0.2.0')
  expect(plan.target).toBe('0.2.1')
  expect(plan.digest).toBe(checksum)
  expect(plan.backupRequired).toBe(true)
  expect(plan.checks).toContain('compatible-database-schema')
  expect(existsSync(join(state, 'prepared', `${plan.id}.json`))).toBe(true)
  expect(existsSync(join(state, 'prepared', `${plan.id}.tar.gz`))).toBe(true)
  const adapter = nativeAdapter(
    root,
    state,
    databasePath,
    inbox,
    async () => {},
    async () => {},
  )
  const inspected = adapter.inspect('admin', { target: '0.2.1', digest: checksum })
  expect(inspected.planId).toBe(plan.id)
  adapter.prepare(inspected)
  expect(
    JSON.parse(readFileSync(join(root, 'releases', '0.2.1', 'version.json'), 'utf8')).server,
  ).toBe('0.2.1')
  expect(existsSync(join(state, 'prepared', `${plan.id}.json`))).toBe(false)
  await expect(
    prepareCoordinatorRelease({
      root,
      state,
      source: databasePath,
      inbox,
      request: {
        operation: 'prepare',
        releaseId: entry.releaseId,
        version: '0.2.1',
        digest: 'd'.repeat(64),
        architecture: arch,
        actor: 'admin',
      },
    }),
  ).rejects.toThrow(/artifact does not match|mismatch/i)
})

test('per-user reminder and skip preferences are persisted independently', () => {
  const ctx = createTestContext()
  cleanup.push(() => ctx.close())
  const updates = ctx.services.softwareUpdates
  expect(updates.preferences('user-a')).toEqual({ skippedReleases: [], reminders: {} })
  updates.updatePreferences(
    'user-a',
    { skipRelease: 'server:0.2.1', snooze: 'tomorrow', remindRelease: 'agent:0.6.4' },
    'user-a',
  )
  const first = updates.preferences('user-a')
  expect(first.skippedReleases).toEqual(['server:0.2.1'])
  expect(first.reminders['agent:0.6.4']).toBeGreaterThan(Date.now())
  expect(updates.preferences('user-b')).toEqual({ skippedReleases: [], reminders: {} })
  updates.updatePreferences('user-a', { clearSkip: 'server:0.2.1' }, 'user-a')
  expect(updates.preferences('user-a').skippedReleases).toEqual([])
  expect(() => updates.updatePreferences('user-a', { skipRelease: '../bad' }, 'user-a')).toThrow(
    /Release identity/,
  )
})
