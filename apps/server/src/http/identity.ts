import type { AppEnv } from '../auth/types.ts'

/** Audit actor for a request: the signed-in user id, or `system` for machine callers. */
export function actorOf(c: { get: (key: 'session') => AppEnv['Variables']['session'] }): string {
  return c.get('session')?.user.id ?? 'system'
}

/** Normalize the architecture aliases accepted by the download endpoint. */
export function normalizedArch(input: string | null): 'amd64' | 'arm64' {
  if (input === 'arm64' || input === 'aarch64') return 'arm64'
  return 'amd64'
}
