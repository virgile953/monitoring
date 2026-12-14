import type { Auth } from './config.ts'

export type SessionData = NonNullable<Awaited<ReturnType<Auth['api']['getSession']>>>

export interface RequestVariables {
  requestId: string
  remoteAddress: string | null
  clientIp: string
  session: SessionData | null
  twoFactorRequiredForAdmins: boolean
}

export interface AppBindings {
  remoteAddress: string | null
}

export type AppEnv = {
  Variables: RequestVariables
  Bindings: AppBindings
}
