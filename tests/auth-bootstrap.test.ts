import { describe, expect, test } from 'bun:test'
import { bootstrapAdministrator } from '../apps/server/src/auth/bootstrap.ts'
import { createAuth } from '../apps/server/src/auth/config.ts'
import type { Logger } from '../apps/server/src/logger.ts'
import { saveSettingsSection } from '../apps/server/src/settings.ts'
import { account, auditEvents, user } from '../packages/database/src/index.ts'
import { createTestContext } from './helpers.ts'

function captureLogger(): { logger: Logger; entries: string[] } {
  const entries: string[] = []
  const logger: Logger = {
    debug(message, fields) {
      entries.push(JSON.stringify({ message, fields }))
    },
    info(message, fields) {
      entries.push(JSON.stringify({ message, fields }))
    },
    warn(message, fields) {
      entries.push(JSON.stringify({ message, fields }))
    },
    error(message, fields) {
      entries.push(JSON.stringify({ message, fields }))
    },
    child() {
      return logger
    },
  }
  return { logger, entries }
}

describe('administrator bootstrap', () => {
  test('creates one explicit administrator, is idempotent and never logs credentials', async () => {
    const context = createTestContext({
      adminEmail: 'bootstrap-admin@example.test',
      adminPassword: 'correct-horse-battery-staple',
    })
    try {
      const { logger, entries } = captureLogger()
      await bootstrapAdministrator(context.services.config, context.runtime.db, logger)
      const usersAfterFirst = context.runtime.db.select().from(user).all()
      expect(usersAfterFirst).toHaveLength(1)
      expect(usersAfterFirst[0]?.role).toBe('admin')
      expect(usersAfterFirst[0]?.email).toBe('bootstrap-admin@example.test')
      const accountsAfterFirst = context.runtime.db.select().from(account).all()
      expect(accountsAfterFirst).toHaveLength(1)
      const originalHash = accountsAfterFirst[0]?.password
      expect(originalHash).toBeTruthy()

      const audits = context.runtime.db.select().from(auditEvents).all()
      expect(audits.filter((event) => event.action === 'admin.bootstrap')).toHaveLength(1)

      const secondLogger = captureLogger()
      const changedConfig = {
        ...context.services.config,
        adminEmail: 'other-admin@example.test',
        adminPassword: 'another-different-password-value',
      }
      await bootstrapAdministrator(changedConfig, context.runtime.db, secondLogger.logger)
      const usersAfterSecond = context.runtime.db.select().from(user).all()
      expect(usersAfterSecond).toHaveLength(1)
      expect(usersAfterSecond[0]?.id).toBe(usersAfterFirst[0]?.id)
      expect(usersAfterSecond[0]?.email).toBe('bootstrap-admin@example.test')
      const accountsAfterSecond = context.runtime.db.select().from(account).all()
      expect(accountsAfterSecond[0]?.password).toBe(originalHash)

      const logged = [...entries, ...secondLogger.entries].join('\n')
      expect(logged).not.toContain('correct-horse-battery-staple')
      expect(logged).not.toContain('another-different-password-value')
      expect(logged).not.toContain('bootstrap-admin@example.test')
      expect(logged).not.toContain('other-admin@example.test')
    } finally {
      context.close()
    }
  })

  test('requires explicit credentials in production and rejects short passwords', async () => {
    const context = createTestContext()
    try {
      const { logger } = captureLogger()
      const production = {
        ...context.services.config,
        isProduction: true,
        adminEmail: undefined,
        adminPassword: undefined,
      }
      await expect(bootstrapAdministrator(production, context.runtime.db, logger)).rejects.toThrow(
        'ADMIN_EMAIL',
      )
      await expect(
        bootstrapAdministrator(
          { ...production, adminEmail: 'admin@example.test', adminPassword: 'short' },
          context.runtime.db,
          logger,
        ),
      ).rejects.toThrow('at least 12')
      expect(context.runtime.db.select().from(user).all()).toHaveLength(0)
    } finally {
      context.close()
    }
  })

  test('development without credentials warns instead of creating an account', async () => {
    const context = createTestContext()
    try {
      const { logger, entries } = captureLogger()
      await bootstrapAdministrator(
        { ...context.services.config, adminEmail: undefined, adminPassword: undefined },
        context.runtime.db,
        logger,
      )
      expect(context.runtime.db.select().from(user).all()).toHaveLength(0)
      expect(entries.join('\n')).toContain('No administrator exists')
    } finally {
      context.close()
    }
  })
})

describe('authentication configuration', () => {
  test('applies configured session lifetime and disables cookie caching', () => {
    const context = createTestContext()
    try {
      saveSettingsSection(context.runtime.db, 'authentication', {
        twoFactorRequiredForAdmins: false,
        sessionExpiryDays: 14,
      })
      const { logger } = captureLogger()
      const auth = createAuth(context.services.config, context.runtime.db, logger)
      const options = (auth as unknown as { options: Record<string, unknown> }).options
      const session = options.session as {
        expiresIn: number
        updateAge: number
        cookieCache: { enabled: boolean }
      }
      expect(session.expiresIn).toBe(14 * 24 * 60 * 60)
      expect(session.updateAge).toBe(24 * 60 * 60)
      expect(session.cookieCache.enabled).toBe(false)
      expect((options.emailAndPassword as { disableSignUp: boolean }).disableSignUp).toBe(true)
    } finally {
      context.close()
    }
  })
})
