import { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import {
  existsSync,
  readFileSync,
  realpathSync,
  renameSync,
  statfsSync,
  statSync,
  symlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import { compareSemVer } from '@monitoring/shared/semver.ts'
import { z } from 'zod'
import { verifyCatalogEnvelope } from '../software-updates/catalog.ts'
import type { Adapter, Plan } from './lifecycle.ts'

const approval = z
  .object({
    from: z.string().regex(/^\d+\.\d+\.\d+$/),
    target: z.string().regex(/^\d+\.\d+\.\d+$/),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    migration: z.string().min(1),
    workers: z.boolean(),
    recovery: z.literal('unchanged-schema'),
    protocol: z.literal(1),
    manualActions: z.literal(false),
  })
  .strict()
function check(condition: unknown): asserts condition {
  if (!condition) throw Error('Native update prerequisite failed')
}
function json(file: string) {
  return JSON.parse(readFileSync(file, 'utf8'))
}
function database<T>(file: string, fn: (db: Database) => T) {
  const db = new Database(file, { readonly: true })
  try {
    return fn(db)
  } finally {
    db.close()
  }
}
function schema(db: Database) {
  return JSON.stringify([
    db.query('select * from __drizzle_migrations order by id').all(),
    db.query('select name,sql from sqlite_schema where sql is not null order by name').all(),
  ])
}
export function nativeAdapter(
  root: string,
  state: string,
  source: string,
  inbox: string,
  control: (action: 'start' | 'stop') => Promise<void>,
  ready: (version: string) => Promise<void>,
): Adapter {
  const current = join(root, 'current')
  const release = (version: string) => join(root, 'releases', version)
  let baseline = ''
  let archive = ''
  let plan: Plan | undefined
  return {
    inspect(actor) {
      const approved = approval.parse(json(join(inbox, 'approval.json')))
      const { from, target, digest, migration } = approved
      check(
        process.platform === 'linux' &&
          ['arm64', 'x64'].includes(process.arch) &&
          compareSemVer(target, from) > 0,
      )
      check(realpathSync(current) === release(from))
      const arch = process.arch === 'x64' ? 'amd64' : 'arm64'
      const { payload } = verifyCatalogEnvelope(
        json(join(inbox, 'release-catalog.json')),
        join(inbox, 'public.pem'),
      )
      const entry = payload.releases.find(
        (e) => e.component === 'server' && e.version === target && e.channel === 'stable',
      )
      const artifact = entry?.artifacts.find(
        (a) => a.architecture === arch && a.platform === 'linux' && a.checksum === digest,
      )
      check(artifact && entry?.databaseMigration === migration)
      const file = join(inbox, artifact.name)
      check(
        statSync(file).size === artifact.sizeBytes &&
          createHash('sha256').update(readFileSync(file)).digest('hex') === digest,
      )
      const manifest = json(join(current, 'version.json'))
      check(
        manifest.server === from &&
          manifest.agentProtocol === 1 &&
          manifest.databaseMigration === migration,
      )
      const storage = statfsSync(state)
      check(storage.bavail * storage.bsize > statSync(source).size * 2 + 67108864)
      const disk = statfsSync(root)
      check(disk.bavail * disk.bsize > artifact.sizeBytes * 10)
      const fingerprint = database(source, (db) => {
        if (actor)
          check(
            db
              .query("select id from user where id=? and role='admin' and coalesce(banned,0)=0")
              .get(actor),
          )
        check(
          !db
            .query(
              "select 1 from provisioning_jobs where status in ('running','queued','retrying') limit 1",
            )
            .get(),
        )
        check(
          !db.query("select 1 from rollouts where status in ('running','paused') limit 1").get(),
        )
        const migrations = db.query('select created_at from __drizzle_migrations order by id').all()
        const journal = json(
          join(current, 'packages/database/migrations/meta/_journal.json'),
        ).entries
        check(
          journal.at(-1)?.tag === migration &&
            JSON.stringify(migrations) ===
              JSON.stringify(journal.map((e: { when: number }) => ({ created_at: e.when }))),
        )
        return schema(db)
      })
      if (actor) {
        baseline = fingerprint
        archive = file
        plan = approved
      }
      return { from, target, digest, migration }
    },
    prepare(p) {
      check(plan?.digest === p.digest)
      const dest = release(p.target)
      check(!existsSync(dest))
      const bytes = readFileSync(archive)
      check(createHash('sha256').update(bytes).digest('hex') === p.digest)
      const dir = join(root, 'releases', crypto.randomUUID())
      const mask = process.umask(0o022)
      try {
        const mkdir = Bun.spawnSync(['/usr/bin/mkdir', dir])
        check(mkdir.success)
        const result = Bun.spawnSync(
          ['/usr/bin/tar', '-xz', '--no-same-owner', '--strip-components=1', '-C', dir],
          { stdin: bytes },
        )
        check(result.success)
      } finally {
        process.umask(mask)
      }
      const manifest = json(join(dir, 'version.json'))
      check(
        manifest.server === p.target &&
          manifest.databaseMigration === p.migration &&
          manifest.agentProtocol === 1,
      )
      for (const name of ['apps/server/dist/index.js', 'apps/web/dist/index.html', 'RELEASE.json'])
        check(statSync(join(dir, name)).isFile())
      check(json(join(dir, 'RELEASE.json')).version === p.target)
      check(
        Bun.spawnSync([
          '/usr/bin/diff',
          '-qr',
          join(current, 'packages/database/migrations'),
          join(dir, 'packages/database/migrations'),
        ]).success,
      )
      renameSync(dir, dest)
    },
    stop: () => control('stop'),
    backup(id) {
      if (!this.compatible()) throw Error('Database schema changed before backup')
      const path = join(state, `${id}.sqlite`)
      database(source, (db) => {
        if (
          db
            .query(
              "select 1 from provisioning_jobs where status in ('running','queued','retrying') limit 1",
            )
            .get()
        )
          throw Error('Active provisioning jobs block update')
        try {
          db.query('VACUUM INTO ?').run(path)
        } catch (error) {
          throw Error(`Backup failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      })
      database(path, (db) => {
        const integrity = (
          db.query('pragma integrity_check').get() as { integrity_check: string } | null
        )?.integrity_check
        if (integrity !== 'ok') throw Error('Backup integrity check failed')
        if (schema(db) !== baseline) throw Error('Backup schema mismatch')
      })
    },
    activate(version) {
      check(plan && [plan.from, plan.target].includes(version))
      const tmp = join(root, crypto.randomUUID())
      symlinkSync(release(version), tmp)
      renameSync(tmp, current)
    },
    async start(version) {
      await control('start')
      await ready(version)
    },
    compatible() {
      return database(source, (db) => schema(db) === baseline)
    },
  }
}
