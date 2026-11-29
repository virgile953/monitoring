import { existsSync } from 'node:fs'
import path from 'node:path'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import type { AppDatabase } from './client.ts'

function defaultMigrationsFolder(): string {
  const bundled = path.join(import.meta.dir, '..', 'migrations')
  if (existsSync(bundled)) return bundled
  return path.join(process.cwd(), 'packages/database/migrations')
}

export const MIGRATIONS_FOLDER = defaultMigrationsFolder()

export function runMigrations(db: AppDatabase, folder = MIGRATIONS_FOLDER): void {
  migrate(db, { migrationsFolder: folder })
}
