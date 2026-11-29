import type { AppDatabase } from '@monitoring/database'
import * as schema from '@monitoring/database'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { admin } from 'better-auth/plugins/admin'
import { twoFactor } from 'better-auth/plugins/two-factor'
import type { AppConfig } from '../config.ts'
import type { Logger } from '../logger.ts'

export function createAuth(config: AppConfig, db: AppDatabase, logger: Logger) {
  return betterAuth({
    appName: 'Infrastructure Monitoring',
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
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
      cookieCache: { enabled: true, maxAge: 300 },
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
            logger.info('auth.user.created', { userId: newUser.id, email: newUser.email })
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
