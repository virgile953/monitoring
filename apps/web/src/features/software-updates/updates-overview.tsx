import type { SoftwareUpdateOverviewDTO } from '@monitoring/protocol'
import { formatBytes } from '@monitoring/shared'
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  DownloadCloudIcon,
  RefreshCwIcon,
  ServerIcon,
  Settings2Icon,
} from 'lucide-react'
import { StatCard } from '@/components/page'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { DownloadStatusBadge, UpdateStatusBadge } from './update-status-badge'

function timestamp(value: number | null): string {
  return value ? new Date(value).toLocaleString() : 'Never'
}

export function UpdatesOverview({
  data,
  isAdmin,
  checking,
  onCheck,
  onOpenTab,
}: {
  data: SoftwareUpdateOverviewDTO
  isAdmin: boolean
  checking: boolean
  onCheck: () => void
  onOpenTab: (tab: 'server' | 'agents' | 'releases' | 'settings') => void
}) {
  const server = data.serverUpdate
  const discovery = data.discovery
  const latestServer = server.availableVersion ?? server.installedVersion
  return (
    <div className="space-y-3">
      {discovery.demoMode ? (
        <Alert>
          <AlertTitle>Demonstration mode — synthetic release data</AlertTitle>
          <AlertDescription>
            Real update discovery and downloads are disabled. The release catalog, cached artifacts
            and failures below are synthetic fixtures for demonstration only.
          </AlertDescription>
        </Alert>
      ) : null}
      {discovery.offline ? (
        <Alert>
          <AlertTitle>Offline mode is active</AlertTitle>
          <AlertDescription>
            No remote release source will be contacted. Locally supplied signed artifacts and the
            last verified catalog remain available.
          </AlertDescription>
        </Alert>
      ) : null}
      {discovery.lastError ? (
        <Alert variant="destructive">
          <AlertTriangleIcon />
          <AlertTitle>Update discovery unavailable</AlertTitle>
          <AlertDescription>{discovery.lastError}</AlertDescription>
        </Alert>
      ) : null}
      {data.cache.failedArtifacts > 0 ? (
        <Alert>
          <AlertTriangleIcon />
          <AlertTitle>Release verification or download failure</AlertTitle>
          <AlertDescription>
            {data.cache.failedArtifacts} cached artifact
            {data.cache.failedArtifacts === 1 ? ' requires' : 's require'} attention. Review the
            releases tab for checksum, integrity or simulated failure details.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Installed server"
          value={<span className="font-mono">{server.installedVersion}</span>}
          detail={`${server.installationMethod} · ${server.development ? 'development build' : server.verifiedOfficial ? 'verified official release' : 'not marked official'}`}
          icon={<ServerIcon className="size-4" />}
        />
        <StatCard
          label="Latest compatible server"
          value={<span className="font-mono">{latestServer}</span>}
          detail={
            server.state === 'update_available' ? 'Update available' : 'No server update available'
          }
          icon={<DownloadCloudIcon className="size-4" />}
        />
        <StatCard
          label="Agents requiring attention"
          value={data.agents.updateAvailable + data.agents.manualIntervention}
          detail={`${data.agents.upToDate} up to date · ${data.agents.offline} offline outdated · ${data.agents.unsupported} unsupported`}
          icon={<AlertTriangleIcon className="size-4" />}
        />
        <StatCard
          label="Verified artifact cache"
          value={formatBytes(data.cache.totalBytes)}
          detail={`${data.cache.readyArtifacts} ready · ${data.cache.failedArtifacts} failed · ${data.cache.pinnedArtifacts} pinned`}
          icon={<CheckCircle2Icon className="size-4" />}
        />
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Update summary</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 text-xs lg:grid-cols-[1fr_auto] lg:items-center">
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Server update
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <UpdateStatusBadge state={server.state} />
                {server.availableVersion ? (
                  <span className="font-mono text-[11px]">
                    {server.installedVersion} → {server.availableVersion}
                  </span>
                ) : null}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Release channel
              </div>
              <div className="mt-1 flex flex-wrap gap-1.5">
                <Badge variant="outline">server: {discovery.serverChannel}</Badge>
                <Badge variant="outline">agents: {discovery.agentChannel}</Badge>
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Outdated / incompatible agents
              </div>
              <div className="mt-1">
                {data.agents.outdated} outdated · {data.agents.incompatible} incompatible ·{' '}
                {data.agents.updateInProgress} updating
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Last successful check
              </div>
              <div className="mt-1">{timestamp(discovery.lastSuccessAt)}</div>
              <div className="text-[10px] text-muted-foreground">
                Source: {discovery.sourceName} ({discovery.effectiveSource})
              </div>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={onCheck}
              disabled={!isAdmin || checking || discovery.offline || discovery.demoMode}
              title={
                !isAdmin
                  ? 'Administrator access required'
                  : discovery.offline
                    ? 'Remote discovery is disabled in offline mode'
                    : undefined
              }
            >
              <RefreshCwIcon className={checking ? 'animate-spin' : undefined} />
              {checking ? 'Checking…' : 'Check for updates'}
            </Button>
            <Button size="sm" variant="outline" onClick={() => onOpenTab('server')}>
              Review server update
            </Button>
            <Button size="sm" variant="outline" onClick={() => onOpenTab('agents')}>
              Review agent updates
            </Button>
            <Button size="sm" variant="outline" onClick={() => onOpenTab('releases')}>
              Manage cached releases
            </Button>
            <Button size="sm" variant="outline" onClick={() => onOpenTab('settings')}>
              <Settings2Icon /> Configure update source
            </Button>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-2 text-[11px] text-muted-foreground sm:grid-cols-3">
        <div className="rounded-md border px-3 py-2">
          Automatic server replacement:{' '}
          <span className="font-medium text-foreground">unsupported</span>
        </div>
        <div className="rounded-md border px-3 py-2">
          Automatic agent installation:{' '}
          <span className="font-medium text-foreground">disabled by default</span>
        </div>
        <div className="rounded-md border px-3 py-2">
          Cache retention:{' '}
          <span className="font-medium text-foreground">
            {data.cache.retention} releases per architecture
          </span>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5 text-[10px]">
        {data.releases
          .flatMap((release) => release.artifacts)
          .slice(0, 8)
          .map((artifact) => (
            <DownloadStatusBadge key={artifact.id} status={artifact.status} />
          ))}
      </div>
    </div>
  )
}
