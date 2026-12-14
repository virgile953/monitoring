import type { AppDatabase } from '@monitoring/database'
import * as schema from '@monitoring/database'
import { PRODUCT } from '@monitoring/shared'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { admin } from 'better-auth/plugins/admin'
import { twoFactor } from 'better-auth/plugins/two-factor'
import type { AppConfig } from '../config.ts'
import type { Logger } from '../logger.ts'
import { getSettings } from '../settings.ts'

export function createAuth(config: AppConfig, db: AppDatabase, logger: Logger) {
  const authentication = getSettings(db).authentication
  const sessionExpiryDays = Math.min(Math.max(authentication.sessionExpiryDays, 1), 365)
  const expiresIn = sessionExpiryDays * 24 * 60 * 60
  const updateAge = Math.min(24 * 60 * 60, Math.floor(expiresIn / 2))
  return betterAuth({
    appName: PRODUCT.name,
    database: drizzleAdapter(db, {
      provider: 'sqlite',
      schema,
    }),
    baseURL: config.appUrl,
    basePath: '/api/auth',
    secret: config.authSecret,
    trustedOrigins: config.trustedOrigins,
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      autoSignIn: true,
    },
    session: {
      expiresIn,
      updateAge,
      // Read the session row on every request so sign-out, revocation, role
      // changes and bans take effect immediately instead of after a cached
      // cookie window.
      cookieCache: { enabled: false },
    },
    rateLimit: {
      enabled: true,
      window: 60,
      max: 120,
      customRules: {
        '/sign-in/email': { window: 60, max: 10 },
        '/two-factor/verify-totp': { window: 60, max: 10 },
        '/two-factor/verify-backup-code': { window: 60, max: 10 },
      },
    },
    plugins: [
      twoFactor({ issuer: 'Infrastructure Monitoring' }),
      admin({ defaultRole: 'viewer', adminRoles: ['admin'] }),
    ],
    advanced: {
      useSecureCookies: config.isProduction,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: 'lax',
        secure: config.isProduction,
      },
      cookiePrefix: 'monitoring',
      ipAddress: { ipAddressHeaders: ['x-forwarded-for', 'x-real-ip'] },
    },
    databaseHooks: {
      session: {
        create: {
          after: async (newSession) => {
            logger.info('auth.session.created', {
              userId: newSession.userId,
              sessionId: newSession.id,
            })
          },
        },
      },
      user: {
        create: {
          after: async (newUser) => {
            logger.info('auth.user.created', { userId: newUser.id })
          },
        },
      },
    },
    onAPIError: {
      onError: (error) => {
        logger.warn('auth.api.error', {
          message: error instanceof Error ? error.message : String(error),
        })
      },
    },
  })
}

export type Auth = ReturnType<typeof createAuth>
