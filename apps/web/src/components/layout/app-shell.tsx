import type { SoftwareUpdateOverviewDTO } from '@monitoring/protocol'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, Outlet, useNavigate } from '@tanstack/react-router'
import {
  ActivityIcon,
  ArchiveIcon,
  BellIcon,
  BoxesIcon,
  ChevronLeftIcon,
  CircleUserIcon,
  DatabaseIcon,
  GaugeIcon,
  HistoryIcon,
  LayoutDashboardIcon,
  LogOutIcon,
  MenuIcon,
  MonitorIcon,
  MoonIcon,
  NetworkIcon,
  PackageIcon,
  RocketIcon,
  ScrollTextIcon,
  SearchIcon,
  SendIcon,
  ServerIcon,
  SettingsIcon,
  ShieldCheckIcon,
  SunIcon,
  WifiOffIcon,
  XIcon,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { CommandPalette } from '@/components/layout/command-palette'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { resetLiveState, useLive } from '@/hooks/use-live'
import { useTheme } from '@/hooks/use-theme'
import { ApiError, api, queryKeys } from '@/lib/api'
import { useCurrentPath, useSessionQuery } from '@/lib/session'
import { cn } from '@/lib/utils'

const groups = [
  {
    label: 'Monitoring',
    items: [
      { label: 'Overview', to: '/', icon: LayoutDashboardIcon },
      { label: 'Machines', to: '/machines', icon: ServerIcon },
      { label: 'Network', to: '/network', icon: NetworkIcon },
      { label: 'Services', to: '/services', icon: BoxesIcon },
      { label: 'Alerts', to: '/alerts', icon: BellIcon },
    ],
  },
  {
    label: 'Management',
    items: [
      { label: 'Agent deployments', to: '/deployments', icon: RocketIcon },
      { label: 'Agent versions', to: '/agent-versions', icon: PackageIcon },
      { label: 'Infrastructure events', to: '/events', icon: HistoryIcon },
      { label: 'Audit logs', to: '/audit', icon: ScrollTextIcon },
    ],
  },
  {
    label: 'Settings',
    items: [
      { label: 'General', to: '/settings/general', icon: SettingsIcon },
      { label: 'Authentication', to: '/settings/authentication', icon: ShieldCheckIcon },
      { label: 'Monitoring configuration', to: '/settings/monitoring', icon: ActivityIcon },
      { label: 'Agent configuration', to: '/settings/agent-configuration', icon: ActivityIcon },
      { label: 'Chart smoothing', to: '/settings/charts', icon: ActivityIcon },
      { label: 'Speedtests', to: '/settings/speedtests', icon: GaugeIcon },
      { label: 'Provider quotas', to: '/settings/provider-quotas', icon: GaugeIcon },
      { label: 'Notifications', to: '/settings/notifications', icon: SendIcon },
      { label: 'Data retention', to: '/settings/retention', icon: DatabaseIcon },
      { label: 'Backups', to: '/settings/backups', icon: ArchiveIcon },
      { label: 'Software updates', to: '/settings/software-updates', icon: PackageIcon },
    ],
  },
] as const

const titles: Record<string, string> = {
  '/': 'Overview',
  '/machines': 'Machines',
  '/network': 'Network',
  '/services': 'Services',
  '/alerts': 'Alerts',
  '/deployments': 'Agent deployments',
  '/agent-versions': 'Agent versions',
  '/events': 'Infrastructure events',
  '/audit': 'Audit logs',
}

function pageTitle(path: string): string {
  if (titles[path]) return titles[path]
  if (path.startsWith('/machines/')) return 'Machine detail'
  if (path.startsWith('/settings/')) return 'Settings'
  return 'Infrastructure'
}

export function AppShell() {
  const path = useCurrentPath()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const session = useSessionQuery()
  const mode = useQuery({
    queryKey: queryKeys.systemMode,
    queryFn: () => api.get<{ demoMode: boolean; simulatorEnabled: boolean }>('/system/mode'),
    staleTime: Number.POSITIVE_INFINITY,
  })
  const updates = useQuery({
    queryKey: queryKeys.softwareUpdates.overview,
    queryFn: () => api.get<SoftwareUpdateOverviewDTO>('/software-updates/overview'),
    staleTime: 300_000,
    refetchInterval: 600_000,
    refetchOnWindowFocus: false,
  })
  const updateIndicator = (() => {
    const value = updates.data
    if (!value) return null
    if (value.discovery.lastError) {
      return { label: 'Update discovery unavailable', tone: 'danger' as const, count: 0 }
    }
    if (value.cache.failedArtifacts > 0) {
      return { label: 'Release verification failure', tone: 'danger' as const, count: 0 }
    }
    const serverAvailable = value.serverUpdate.state === 'update_available'
    const agentCount = value.agents.updateAvailable + value.agents.manualIntervention
    if (!serverAvailable && agentCount === 0) return null
    const parts: string[] = []
    if (serverAvailable) parts.push('Server update available')
    if (agentCount > 0)
      parts.push(`${agentCount} agent update${agentCount === 1 ? '' : 's'} available`)
    return {
      label: parts.join(' · '),
      tone: serverAvailable ? ('warning' as const) : ('info' as const),
      count: (serverAvailable ? 1 : 0) + agentCount,
    }
  })()
  const { status } = useLive()
  const { theme, setTheme } = useTheme()
  const [collapsed, setCollapsed] = useState(
    () => localStorage.getItem('monitoring-sidebar') === 'collapsed',
  )
  const [mobileOpen, setMobileOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const openButtonRef = useRef<HTMLButtonElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    localStorage.setItem('monitoring-sidebar', collapsed ? 'collapsed' : 'expanded')
  }, [collapsed])

  useEffect(() => {
    if (path) setMobileOpen(false)
  }, [path])

  useEffect(() => {
    if (!mobileOpen) return
    closeButtonRef.current?.focus()
    const listener = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setMobileOpen(false)
      openButtonRef.current?.focus()
    }
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [mobileOpen])

  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setPaletteOpen((open) => !open)
      }
    }
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])

  const logout = useMutation({
    mutationFn: async () => {
      try {
        await api.post('/api/v1/auth/logout')
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 401) throw error
      }
    },
    onSuccess: async () => {
      queryClient.clear()
      resetLiveState()
      await navigate({ to: '/login' })
    },
    onError: (error: Error) => toast.error(error.message),
  })

  const cycleTheme = () =>
    setTheme(theme === 'dark' ? 'light' : theme === 'light' ? 'system' : 'dark')
  const ThemeIcon = theme === 'dark' ? MoonIcon : theme === 'light' ? SunIcon : MonitorIcon
  const user = session.data?.user

  return (
    <div className="flex min-h-dvh bg-background">
      {mobileOpen ? (
        <button
          type="button"
          aria-label="Close navigation"
          className="fixed inset-0 z-30 bg-black/60 md:hidden"
          onClick={() => setMobileOpen(false)}
        />
      ) : null}
      <aside
        id="app-navigation"
        aria-label="Primary navigation"
        className={cn(
          'fixed inset-y-0 left-0 z-40 flex w-60 flex-col border-r bg-card/60 transition-transform md:sticky md:top-0 md:h-dvh md:translate-x-0',
          collapsed ? 'md:w-14' : 'md:w-60',
          mobileOpen
            ? 'visible translate-x-0'
            : 'invisible -translate-x-full pointer-events-none md:visible md:pointer-events-auto',
        )}
      >
        <div className="flex h-12 items-center gap-2 border-b px-3">
          <div className="flex size-7 shrink-0 items-center justify-center rounded-md border bg-background">
            <ActivityIcon className="size-4 text-primary" />
          </div>
          {!collapsed ? (
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-semibold">Infrastructure</div>
              <div className="truncate text-[10px] text-muted-foreground">Monitoring console</div>
            </div>
          ) : null}
          <Button
            variant="ghost"
            size="icon-sm"
            className="ml-auto hidden md:inline-flex"
            onClick={() => setCollapsed((value) => !value)}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            <ChevronLeftIcon className={cn('transition-transform', collapsed && 'rotate-180')} />
          </Button>
          <Button
            ref={closeButtonRef}
            variant="ghost"
            size="icon-sm"
            className="ml-auto md:hidden"
            onClick={() => setMobileOpen(false)}
            aria-label="Close sidebar"
          >
            <XIcon />
          </Button>
        </div>

        <nav className="scrollbar-thin flex-1 overflow-y-auto px-2 py-3">
          {groups.map((group) => (
            <div key={group.label} className="mb-4">
              {!collapsed ? (
                <div className="px-2 pb-1.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  {group.label}
                </div>
              ) : null}
              <div className="space-y-0.5">
                {group.items.map((item) => {
                  const active =
                    item.to === '/'
                      ? path === '/'
                      : path === item.to || path.startsWith(`${item.to}/`)
                  const link = (
                    <Link
                      key={item.to}
                      to={item.to as never}
                      onClick={() => setMobileOpen(false)}
                      className={cn(
                        'flex h-8 items-center gap-2 rounded-md px-2 text-xs transition-colors',
                        active
                          ? 'bg-accent font-medium text-accent-foreground'
                          : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
                        collapsed && 'justify-center px-0',
                      )}
                    >
                      <item.icon className="size-3.5 shrink-0" />
                      {!collapsed ? (
                        <span className="truncate">{item.label}</span>
                      ) : (
                        <span className="sr-only">{item.label}</span>
                      )}
                    </Link>
                  )
                  if (!collapsed) return link
                  return (
                    <Tooltip key={item.to}>
                      <TooltipTrigger asChild>{link}</TooltipTrigger>
                      <TooltipContent side="right">{item.label}</TooltipContent>
                    </Tooltip>
                  )
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className="border-t p-2">
          {!collapsed ? (
            <div className="mb-1 flex items-center gap-2 rounded-md px-2 py-1.5">
              <CircleUserIcon className="size-4 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[11px] font-medium">
                  {user?.name ?? user?.email ?? 'Account'}
                </div>
                <div className="truncate text-[10px] text-muted-foreground">
                  {user?.role ?? 'viewer'}
                </div>
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={() => logout.mutate()}
                aria-label="Sign out"
                disabled={logout.isPending}
              >
                <LogOutIcon />
              </Button>
            </div>
          ) : (
            <Button
              variant="ghost"
              size="icon-sm"
              className="w-full"
              onClick={() => logout.mutate()}
              aria-label="Sign out"
            >
              <LogOutIcon />
            </Button>
          )}
          {!collapsed ? (
            <div className="px-2 text-[10px] text-muted-foreground">
              Protocol v1 · v{updates.data?.buildInfo.version ?? '0.1.0'}
            </div>
          ) : null}
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-12 items-center gap-2 border-b bg-background/90 px-3 backdrop-blur">
          <Button
            ref={openButtonRef}
            variant="ghost"
            size="icon-sm"
            className="md:hidden"
            onClick={() => setMobileOpen(true)}
            aria-label="Open navigation"
            aria-expanded={mobileOpen}
            aria-controls="app-navigation"
          >
            <MenuIcon />
          </Button>
          <div className="flex min-w-0 items-center gap-1.5 text-xs">
            <span className="hidden text-muted-foreground sm:inline">monitoring</span>
            <span className="hidden text-muted-foreground sm:inline">/</span>
            <span className="truncate font-medium">{pageTitle(path)}</span>
          </div>
          <div className="ml-auto flex items-center gap-1">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="mr-1 hidden h-7 items-center gap-2 rounded-md border bg-card px-2.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent sm:flex"
            >
              <SearchIcon className="size-3.5" />
              Search
              <kbd className="rounded border px-1 font-mono text-[9px]">⌘K</kbd>
            </button>
            {updateIndicator ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Link
                    to="/settings/software-updates"
                    aria-label={updateIndicator.label}
                    className={cn(
                      'mr-1 flex h-7 items-center gap-1.5 rounded-md border px-2 text-[10px] transition-colors hover:bg-accent',
                      updateIndicator.tone === 'danger'
                        ? 'border-destructive/50 text-destructive'
                        : updateIndicator.tone === 'warning'
                          ? 'border-amber-500/50 text-amber-700 dark:text-amber-300'
                          : 'text-muted-foreground',
                    )}
                  >
                    <PackageIcon className="size-3.5" />
                    <span className="hidden sm:inline">Updates</span>
                    {updateIndicator.count > 0 ? (
                      <span className="rounded bg-current/10 px-1 font-mono">
                        {updateIndicator.count}
                      </span>
                    ) : null}
                  </Link>
                </TooltipTrigger>
                <TooltipContent>{updateIndicator.label}</TooltipContent>
              </Tooltip>
            ) : null}
            <div
              className={cn(
                'mr-1 flex items-center gap-1.5 rounded-md border px-2 py-1 text-[10px]',
                status === 'connected'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : status === 'connecting'
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-destructive',
              )}
              title={
                status === 'connected' ? 'Live updates connected' : 'Live updates disconnected'
              }
            >
              {status === 'connected' ? (
                <span className="size-1.5 rounded-full bg-current" />
              ) : (
                <WifiOffIcon className="size-3" />
              )}
              <span className="hidden sm:inline">
                {status === 'connected'
                  ? 'Live'
                  : status === 'connecting'
                    ? 'Connecting'
                    : 'Offline'}
              </span>
            </div>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={cycleTheme}
                  aria-label={`Theme: ${theme}`}
                >
                  <ThemeIcon />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Theme: {theme}</TooltipContent>
            </Tooltip>
            {user?.role === 'admin' ? <Badge variant="outline">admin</Badge> : null}
          </div>
        </header>
        {mode.data?.demoMode ? (
          <div className="border-b bg-amber-500/10 px-3 py-1.5 text-center text-[11px] text-amber-700 dark:text-amber-300">
            Demonstration mode · synthetic machines only · remote operations and notifications are
            disabled
          </div>
        ) : null}
        <main className="min-w-0 flex-1 p-3 md:p-5">
          <Outlet />
        </main>
      </div>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </div>
  )
}
