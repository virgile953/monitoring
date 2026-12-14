import { type QueryClient, useQuery } from '@tanstack/react-query'
import { useRouterState } from '@tanstack/react-router'
import { fetchSession, queryKeys } from './api'

/**
 * Shell-level session and location hooks.
 *
 * These live outside the root route so layout components can consume them
 * without importing the route tree that renders those components.
 */
export function useSessionQuery() {
  return useQuery({
    queryKey: queryKeys.session,
    queryFn: fetchSession,
    staleTime: 15_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  })
}

/** Removes cached application queries while preserving the current session entry. */
export function clearUserScopedQueries(queryClient: Pick<QueryClient, 'removeQueries'>): void {
  queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== 'session' })
}

export function useCurrentPath(): string {
  return useRouterState({ select: (state) => state.location.pathname })
}
