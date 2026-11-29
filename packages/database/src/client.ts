import { Database } from 'bun:sqlite'
import { type BunSQLiteDatabase, drizzle } from 'drizzle-orm/bun-sqlite'
import * as schema from './schema.ts'

export type AppDatabase = BunSQLiteDatabase<typeof schema>
export interface DatabaseHandle {
  sqlite: Database
  db: AppDatabase
  path: string
}

export interface OpenDatabaseOptions {
  readonly?: boolean
  skipPragmas?: boolean
}

export function openDatabase(path: string, options: OpenDatabaseOptions = {}): DatabaseHandle {
  const sqlite = new Database(path, { create: !options.readonly, readonly: options.readonly })
  if (!options.skipPragmas) {
    sqlite.exec('PRAGMA journal_mode = WAL')
    sqlite.exec('PRAGMA foreign_keys = ON')
    sqlite.exec('PRAGMA busy_timeout = 5000')
    sqlite.exec('PRAGMA synchronous = NORMAL')
    sqlite.exec('PRAGMA temp_store = MEMORY')
    sqlite.exec('PRAGMA wal_autocheckpoint = 1000')
    sqlite.exec('PRAGMA cache_size = -16000')
    sqlite.exec('PRAGMA trusted_schema = OFF')
  }
  const db = drizzle(sqlite, { schema })
  return { sqlite, db, path }
}

export function closeDatabase(handle: DatabaseHandle): void {
  try {
    handle.sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  } catch {
    // The database may already be closed or read-only.
  }
  handle.sqlite.close()
}

export function databaseFileSize(handle: DatabaseHandle): number {
  try {
    const row = handle.sqlite
      .query('SELECT page_count * page_size AS size FROM pragma_page_count(), pragma_page_size()')
      .get() as { size: number } | null
    return row?.size ?? 0
  } catch {
    return 0
  }
}
