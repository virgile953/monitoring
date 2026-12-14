import { sql } from 'drizzle-orm'
import { integer, text } from 'drizzle-orm/sqlite-core'

/** Column helpers shared by the domain schema modules. */
export const ms = (name: string) => integer(name)
export const json = <T>(name: string) => text(name, { mode: 'json' }).$type<T>()
export const bool = (name: string) => integer(name, { mode: 'boolean' })
export const nowSql = sql`(unixepoch() * 1000)`
