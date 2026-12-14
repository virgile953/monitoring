import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { json, ms, nowSql } from './_columns.ts'

export const appSettings = sqliteTable('app_settings', {
  key: text('key').primaryKey(),
  value: json<unknown>('value').notNull(),
  updatedAt: ms('updated_at').notNull().default(nowSql),
  updatedBy: text('updated_by'),
})

export const schemaVersion = sqliteTable('schema_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
})
