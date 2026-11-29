import { envString } from '@monitoring/shared/env.ts'
import { closeDatabase, openDatabase } from './client.ts'
import { runMigrations } from './migrate.ts'

const databasePath = envString('DATABASE_PATH', './data/monitoring.sqlite')
const handle = openDatabase(databasePath)
try {
  runMigrations(handle.db)
  console.log(`Migrations applied to ${databasePath}`)
} finally {
  closeDatabase(handle)
}
