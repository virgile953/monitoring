import { createRoute } from '@tanstack/react-router'
import { rootRoute } from '@/routes/root'
import { GenericSettingsPage } from './settings-layout'

export const settingsGeneralRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/general',
  component: () => <GenericSettingsPage section="general" />,
})
export const settingsAuthenticationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/authentication',
  component: () => <GenericSettingsPage section="authentication" />,
})
export const settingsMonitoringRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/monitoring',
  component: () => <GenericSettingsPage section="monitoring" />,
})
export const settingsRetentionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/retention',
  component: () => <GenericSettingsPage section="retention" />,
})
