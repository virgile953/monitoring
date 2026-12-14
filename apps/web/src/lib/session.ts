import { useQuery } from '@tanstack/react-query'
import { useRouterState } from '@tanstack/react-router'
import { queryKeys } from './api'

/**
 * Shell-level session and location hooks.
 *
 * These live outside the root route so layout components can consume them
 * without importing the route tree that renders those components.
 */
export function useSessionQuery() {
  return useQuery({
    queryKey: queryKeys.session,
    queryFn: async () => {
      const response = await fetch('/api/v1/auth/me', { credentials: 'same-origin' })
      if (!response.ok) return null
      return (await response.json()) as {
        user: { id: string; name: string; email: string; role: string }
      }
    },
    staleTime: 30_000,
  })
}

export function useCurrentPath(): string {
  return useRouterState({ select: (state) => state.location.pathname })
}
