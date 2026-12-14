import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '@monitoring/database'
import { account, auditEvents, user } from '@monitoring/database'
import { hashPassword } from 'better-auth/crypto'
import { count, eq } from 'drizzle-orm'
import type { AppConfig } from '../config.ts'
import type { Logger } from '../logger.ts'

export async function bootstrapAdministrator(
  config: AppConfig,
  db: AppDatabase,
  logger: Logger,
): Promise<void> {
  const existing = db.select({ value: count() }).from(user).get()
  if ((existing?.value ?? 0) > 0) return

  if (!config.adminEmail || !config.adminPassword) {
    if (config.isProduction) {
      throw new Error(
        'No users exist. Set ADMIN_EMAIL and ADMIN_PASSWORD for the initial administrator bootstrap.',
      )
    }
    logger.warn(
      'No administrator exists. Set ADMIN_EMAIL and ADMIN_PASSWORD (or run the seed script) before signing in.',
    )
    return
  }
  if (config.adminPassword.length < 12) {
    throw new Error('ADMIN_PASSWORD must be at least 12 characters')
  }

  const passwordHash = await hashPassword(config.adminPassword)
  const now = new Date()
  const userId = randomUUID()
  db.transaction((tx) => {
    tx.insert(user)
      .values({
        id: userId,
        name: 'Administrator',
        email: config.adminEmail!.toLowerCase(),
        emailVerified: true,
        role: 'admin',
        createdAt: now,
        updatedAt: now,
      })
      .run()
    tx.insert(account)
      .values({
        id: randomUUID(),
        accountId: userId,
        providerId: 'credential',
        userId,
        password: passwordHash,
        createdAt: now,
        updatedAt: now,
      })
      .run()
    tx.insert(auditEvents)
      .values({
        actorType: 'system',
        actorId: null,
        action: 'admin.bootstrap',
        targetType: 'user',
        targetId: userId,
        details: null,
      })
      .run()
  })
  logger.info('auth.admin.bootstrap', { userId })
}

export async function createCredentialUser(
  db: AppDatabase,
  input: { name: string; email: string; password: string; role: 'admin' | 'viewer' },
): Promise<string> {
  const passwordHash = await hashPassword(input.password)
  const now = new Date()
  const userId = randomUUID()
  db.transaction((tx) => {
    tx.insert(user)
      .values({
        id: userId,
        name: input.name,
        email: input.email.toLowerCase(),
        emailVerified: true,
        role: input.role,
        createdAt: now,
        updatedAt: now,
      })
      .run()
    tx.insert(account)
      .values({
        id: randomUUID(),
        accountId: userId,
        providerId: 'credential',
        userId,
        password: passwordHash,
        createdAt: now,
        updatedAt: now,
      })
      .run()
  })
  return userId
}

export async function ensureUserRole(db: AppDatabase, email: string, role: 'admin' | 'viewer') {
  const existing = db.select().from(user).where(eq(user.email, email.toLowerCase())).get()
  if (!existing) return false
  db.update(user).set({ role, updatedAt: new Date() }).where(eq(user.id, existing.id)).run()
  return true
}
