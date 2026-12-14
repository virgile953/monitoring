import type { Auth } from '../auth/config.ts'
import type { AppConfig } from '../config.ts'
import type { ServiceContainer } from '../context.ts'
import type { Logger } from '../logger.ts'
import type { RateLimiter } from '../rate-limit.ts'

/**
 * Dependencies shared by every route module.
 *
 * Route modules receive the composed services rather than importing the
 * database or configuration directly, which keeps them composable and makes
 * their trust boundaries explicit.
 */
export interface AppDependencies {
  config: AppConfig
  services: ServiceContainer
  auth: Auth
  logger: Logger
  enrollmentLimiter: RateLimiter
  downloadLimiter: RateLimiter
  speedtestLimiter: RateLimiter
}
