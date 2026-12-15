import type { QueryClient } from '@tanstack/react-query'
import { useQueryClient } from '@tanstack/react-query'
import { createRootRouteWithContext, Link, Outlet, useNavigate } from '@tanstack/react-router'
import { HomeIcon, Loader2Icon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { RackyBrand } from '@/components/branding/racky-brand'
import { AppShell } from '@/components/layout/app-shell'
import { Button } from '@/components/ui/button'
import { TooltipProvider } from '@/components/ui/tooltip'
import { LiveProvider, resetLiveState } from '@/hooks/use-live'
import { api, REAUTH_REQUIRED_EVENT, SESSION_INVALID_EVENT } from '@/lib/api'
import { clearUserScopedQueries, useCurrentPath, useSessionQuery } from '@/lib/session'

export interface RouterContext {
  queryClient: QueryClient
}

export const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: RootComponent,
  notFoundComponent: () => (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-background px-4 text-center">
      <RackyBrand size={104} status="empty" label="Racky could not find that page" />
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
        <RackyBrand
          size={104}
          status={isAuth ? 'empty' : 'incident'}
          label={isAuth ? 'Racky at access denied' : 'Racky reports an application error'}
        />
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
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const isLogin = path === '/login'
  const identityKey = session.data ? `${session.data.user.id}:${session.data.user.role}` : null
  const previousIdentity = useRef<string | null | undefined>(undefined)
  const [reauthRequired, setReauthRequired] = useState(false)

  useEffect(() => {
    if (!isLogin && !session.isLoading && !session.data) {
      void navigate({ to: '/login' })
    }
  }, [isLogin, navigate, session.data, session.isLoading])

  // Drop all data scoped to a previous authenticated user on logout, role change
  // or account switch. Initial session resolution (including first navigation
  // after sign-in) must not clear queries started while the page mounts.
  useEffect(() => {
    const previous = previousIdentity.current
    previousIdentity.current = identityKey
    if (previous === identityKey) return
    setReauthRequired(false)
    if (previous === undefined || previous === null) return
    clearUserScopedQueries(queryClient)
    resetLiveState()
  }, [queryClient, identityKey])

  useEffect(() => {
    const onInvalid = () => {
      queryClient.clear()
      resetLiveState()
      if (path !== '/login') void navigate({ to: '/login' })
    }
    const onReauth = () => setReauthRequired(true)
    window.addEventListener(SESSION_INVALID_EVENT, onInvalid)
    window.addEventListener(REAUTH_REQUIRED_EVENT, onReauth)
    return () => {
      window.removeEventListener(SESSION_INVALID_EVENT, onInvalid)
      window.removeEventListener(REAUTH_REQUIRED_EVENT, onReauth)
    }
  }, [navigate, path, queryClient])

  const signOutForReauth = async () => {
    try {
      await api.post('/api/v1/auth/logout')
    } catch {
      // The server may already have invalidated the session.
    }
    queryClient.clear()
    resetLiveState()
    setReauthRequired(false)
    // A hard navigation avoids racing the unauthenticated redirect effect with
    // a router navigation that the cleared session cache would cancel.
    window.location.replace('/login')
  }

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
      {reauthRequired ? (
        <div
          role="alert"
          className="fixed inset-x-0 top-0 z-50 flex flex-wrap items-center justify-center gap-2 border-b border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 backdrop-blur dark:text-amber-200"
        >
          <span>
            Reauthentication required: sign out and sign in again before making sensitive changes.
          </span>
          <Button size="sm" variant="outline" onClick={() => void signOutForReauth()}>
            Sign out
          </Button>
        </div>
      ) : null}
      <LiveProvider>
        <AppShell />
      </LiveProvider>
    </TooltipProvider>
  )
}
