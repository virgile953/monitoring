import type { QueryClient } from '@tanstack/react-query'
import { useQuery } from '@tanstack/react-query'
import {
  createRootRouteWithContext,
  Link,
  Outlet,
  useNavigate,
  useRouterState,
} from '@tanstack/react-router'
import { AlertTriangleIcon, HomeIcon, Loader2Icon } from 'lucide-react'
import { useEffect } from 'react'
import { AppShell } from '@/components/layout/app-shell'
import { Button } from '@/components/ui/button'
import { TooltipProvider } from '@/components/ui/tooltip'
import { LiveProvider } from '@/hooks/use-live'
import { queryKeys } from '@/lib/api'

export interface RouterContext {
  queryClient: QueryClient
}

export const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: RootComponent,
  notFoundComponent: () => (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-background text-center">
      <div className="text-sm font-medium">Page not found</div>
      <p className="max-w-sm text-xs text-muted-foreground">
        The requested page does not exist or was moved.
      </p>
      <Button asChild size="sm">
        <Link to="/">
          <HomeIcon /> Overview
        </Link>
      </Button>
    </div>
  ),
  errorComponent: ({ error, reset }) => {
    const isAuth = error instanceof Error && /unauthor|forbidden|401|403/i.test(error.message)
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-background px-4 text-center">
        <AlertTriangleIcon className="size-6 text-destructive" />
        <div className="text-sm font-medium">
          {isAuth ? 'Access denied' : 'Something went wrong'}
        </div>
        <p className="max-w-md text-xs text-muted-foreground">
          {error instanceof Error ? error.message : String(error)}
        </p>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => reset()}>
            Retry
          </Button>
          <Button size="sm" asChild>
            <Link to="/">Overview</Link>
          </Button>
        </div>
      </div>
    )
  },
  pendingComponent: () => <div className="h-dvh bg-background" />,
})

function RootComponent() {
  const path = useCurrentPath()
  const session = useSessionQuery()
  const navigate = useNavigate()
  const isLogin = path === '/login'

  useEffect(() => {
    if (!isLogin && !session.isLoading && !session.data) {
      void navigate({ to: '/login' })
    }
  }, [isLogin, navigate, session.data, session.isLoading])

  if (isLogin) return <Outlet />
  if (session.isLoading) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-background text-xs text-muted-foreground">
        <Loader2Icon className="mr-2 size-4 animate-spin" /> Loading session
      </div>
    )
  }
  if (!session.data) return null
  return (
    <TooltipProvider delayDuration={200}>
      <LiveProvider>
        <AppShell />
      </LiveProvider>
    </TooltipProvider>
  )
}

// Keeps the query client available for shell-level session data without prop drilling.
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
