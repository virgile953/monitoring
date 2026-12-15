import { createRoute, createRouter, lazyRouteComponent } from '@tanstack/react-router'
import { agentVersionsRoute } from '@/pages/agent-versions'
import { alertsRoute } from '@/pages/alerts'
import { auditRoute } from '@/pages/audit'
import { deploymentsRoute } from '@/pages/deployments'
import { eventsRoute } from '@/pages/events'
import { loginRoute } from '@/pages/login'
import { machineDetailRoute } from '@/pages/machine-detail'
import { machinesRoute } from '@/pages/machines'
import { networkRoute } from '@/pages/network'
import { overviewRoute } from '@/pages/overview'
import { servicesRoute } from '@/pages/services'
import {
  settingsAgentConfigurationGlobalRoute,
  settingsAgentConfigurationProfilesRoute,
  settingsAgentConfigurationRoute,
  settingsAgentConfigurationSynchronizationRoute,
} from '@/pages/settings/agent-configuration'
import { backupsRoute } from '@/pages/settings/backups'
import { settingsChartsRoute } from '@/pages/settings/charts'
import { notificationsRoute } from '@/pages/settings/notifications'
import { quotasRoute } from '@/pages/settings/quotas'
import {
  settingsAuthenticationRoute,
  settingsGeneralRoute,
  settingsMonitoringRoute,
  settingsRetentionRoute,
} from '@/pages/settings/sections'
import { softwareUpdatesRoute } from '@/pages/settings/software-updates'
import { speedtestSettingsRoute } from '@/pages/settings/speedtests'
import { rootRoute } from '@/routes/root'

const rackyPlaygroundRoute = import.meta.env.DEV
  ? createRoute({
      getParentRoute: () => rootRoute,
      path: '/dev/racky',
      component: lazyRouteComponent(
        () => import('@/pages/dev/racky-playground'),
        'RackyPlayground',
      ),
    })
  : null

export const routeTree = rootRoute.addChildren([
  overviewRoute,
  machinesRoute,
  machineDetailRoute,
  networkRoute,
  servicesRoute,
  eventsRoute,
  alertsRoute,
  deploymentsRoute,
  agentVersionsRoute,
  auditRoute,
  settingsGeneralRoute,
  settingsAuthenticationRoute,
  settingsMonitoringRoute,
  settingsChartsRoute,
  settingsRetentionRoute,
  quotasRoute,
  notificationsRoute,
  backupsRoute,
  softwareUpdatesRoute,
  settingsAgentConfigurationRoute,
  settingsAgentConfigurationGlobalRoute,
  settingsAgentConfigurationProfilesRoute,
  settingsAgentConfigurationSynchronizationRoute,
  speedtestSettingsRoute,
  loginRoute,
  ...(rackyPlaygroundRoute ? [rackyPlaygroundRoute] : []),
])

export const router = createRouter({
  routeTree,
  context: { queryClient: undefined! },
  defaultPreload: 'intent',
  scrollRestoration: true,
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
