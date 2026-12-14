import type { SoftwareUpdateOverviewDTO } from '@monitoring/protocol'
import { useQuery } from '@tanstack/react-query'
import { createRoute } from '@tanstack/react-router'
import { RefreshCwIcon } from 'lucide-react'
import { useState } from 'react'
import { ErrorState, LoadingState, PageHeader } from '@/components/page'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { AgentUpdatesTable } from '@/features/software-updates/agent-updates-table'
import { useSoftwareUpdateActions } from '@/features/software-updates/mutations'
import { ReleaseInventory } from '@/features/software-updates/release-inventory'
import { ServerUpdateCard } from '@/features/software-updates/server-update-card'
import { UpdateSettings } from '@/features/software-updates/update-settings'
import { UpdatesOverview } from '@/features/software-updates/updates-overview'
import { api, queryKeys } from '@/lib/api'
import { useSessionQuery } from '@/lib/session'
import { rootRoute } from '@/routes/root'
import { SettingsTabs } from './settings-layout'

export const softwareUpdatesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/software-updates',
  component: SoftwareUpdatesPage,
})

function SoftwareUpdatesPage() {
  const session = useSessionQuery()
  const isAdmin = session.data?.user.role === 'admin'
  const actions = useSoftwareUpdateActions()
  const [activeTab, setActiveTab] = useState('overview')
  const overview = useQuery({
    queryKey: queryKeys.softwareUpdates.overview,
    queryFn: () => api.get<SoftwareUpdateOverviewDTO>('/software-updates/overview'),
    refetchInterval: (query) => {
      const data = query.state.data
      const activeDownload = data?.releases.some((release) =>
        release.artifacts.some((artifact) =>
          ['queued', 'downloading', 'verifying'].includes(artifact.status),
        ),
      )
      return activeDownload ? 750 : 15_000
    },
  })

  if (overview.isLoading) return <LoadingState />
  if (overview.error) {
    return <ErrorState error={overview.error} onRetry={() => overview.refetch()} />
  }
  const data = overview.data
  if (!data) return <LoadingState />

  return (
    <div>
      <PageHeader
        title="Software updates"
        description="Version discovery, compatibility, verified release caching and installation-specific upgrade guidance. Existing Agent deployments and Agent versions remain the execution controls for rollouts and rollback."
        actions={
          <Button
            size="sm"
            onClick={() => actions.check.mutate()}
            disabled={
              !isAdmin ||
              actions.check.isPending ||
              data.discovery.offline ||
              data.discovery.demoMode
            }
            title={
              !isAdmin
                ? 'Administrator access required'
                : data.discovery.offline
                  ? 'Remote discovery is disabled in offline mode'
                  : data.discovery.demoMode
                    ? 'Real discovery is disabled in demonstration mode'
                    : undefined
            }
          >
            <RefreshCwIcon className={actions.check.isPending ? 'animate-spin' : undefined} />
            {actions.check.isPending ? 'Checking…' : 'Check for updates'}
          </Button>
        }
      />
      <SettingsTabs active="software-updates" />
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="server">Server</TabsTrigger>
          <TabsTrigger value="agents">Agents</TabsTrigger>
          <TabsTrigger value="releases">Releases &amp; cache</TabsTrigger>
          <TabsTrigger value="settings">Update settings</TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="mt-3">
          <UpdatesOverview
            data={data}
            isAdmin={isAdmin}
            checking={actions.check.isPending}
            onCheck={() => actions.check.mutate()}
            onOpenTab={(tab) => setActiveTab(tab)}
          />
        </TabsContent>
        <TabsContent value="server" className="mt-3">
          <ServerUpdateCard server={data.serverUpdate} isAdmin={isAdmin} />
        </TabsContent>
        <TabsContent value="agents" className="mt-3">
          <AgentUpdatesTable data={data} isAdmin={isAdmin} />
        </TabsContent>
        <TabsContent value="releases" className="mt-3">
          <ReleaseInventory data={data} isAdmin={isAdmin} />
        </TabsContent>
        <TabsContent value="settings" className="mt-3">
          <UpdateSettings isAdmin={isAdmin} demoMode={data.discovery.demoMode} />
        </TabsContent>
      </Tabs>
    </div>
  )
}
