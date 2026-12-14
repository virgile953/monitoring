import { createRoute } from '@tanstack/react-router'
import { GlobalDefaultsPage } from '@/features/agent-configuration/global-defaults-page'
import { AgentConfigurationOverviewPage } from '@/features/agent-configuration/overview-page'
import { ProfilesPage } from '@/features/agent-configuration/profiles-page'
import { SynchronizationPage } from '@/features/agent-configuration/synchronization-page'
import { rootRoute } from '@/routes/root'

export const settingsAgentConfigurationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/agent-configuration',
  component: AgentConfigurationOverviewPage,
})

export const settingsAgentConfigurationGlobalRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/agent-configuration/global',
  component: GlobalDefaultsPage,
})

export const settingsAgentConfigurationProfilesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/agent-configuration/profiles',
  component: ProfilesPage,
})

export const settingsAgentConfigurationSynchronizationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/agent-configuration/synchronization',
  component: SynchronizationPage,
})
