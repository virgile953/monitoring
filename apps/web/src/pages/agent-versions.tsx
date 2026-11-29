import type { AgentReleaseDTO } from '@monitoring/protocol'
import { formatBytes, formatDate } from '@monitoring/shared'
import { useQuery } from '@tanstack/react-query'
import { createRoute } from '@tanstack/react-router'
import { PackageIcon } from 'lucide-react'
import { EmptyState, ErrorState, LoadingState, PageHeader } from '@/components/page'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { api, queryKeys } from '@/lib/api'
import { rootRoute } from '@/routes/root'

export const agentVersionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/agent-versions',
  component: AgentVersionsPage,
})

function AgentVersionsPage() {
  const releases = useQuery({
    queryKey: queryKeys.releases,
    queryFn: () => api.get<AgentReleaseDTO[]>('/agent-releases'),
  })
  return (
    <div>
      <PageHeader
        title="Agent versions"
        description="Signed agent artifacts discovered from the local release manifest. Installed counts reflect machine-reported versions."
      />
      {releases.isLoading ? (
        <LoadingState />
      ) : releases.error ? (
        <ErrorState error={releases.error} onRetry={() => releases.refetch()} />
      ) : !releases.data?.length ? (
        <EmptyState
          title="No agent releases"
          description="Run `bun run agent:build` and publish artifacts/manifest.json on the server."
          icon={<PackageIcon className="size-7" />}
        />
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {releases.data.map((release) => (
            <Card key={release.id}>
              <CardHeader className="flex-row items-start justify-between">
                <div>
                  <CardTitle className="font-mono">{release.version}</CardTitle>
                  <div className="mt-1 text-xs text-muted-foreground">
                    {release.arch} · protocol v{release.protocolVersion}
                  </div>
                </div>
                <Badge variant={release.channel === 'stable' ? 'success' : 'secondary'}>
                  {release.channel}
                </Badge>
              </CardHeader>
              <CardContent className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
                <Field label="Installed machines" value={String(release.installedMachines)} />
                <Field label="Artifact size" value={formatBytes(release.sizeBytes)} />
                <Field label="Built" value={formatDate(release.buildTimestamp)} />
                <Field label="Published" value={formatDate(release.createdAt)} />
                <div className="col-span-2">
                  <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                    SHA-256
                  </div>
                  <code className="break-all font-mono text-[10px]">{release.checksum}</code>
                </div>
                {release.notes ? (
                  <div className="col-span-2 text-muted-foreground">{release.notes}</div>
                ) : null}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  )
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div>{value}</div>
    </div>
  )
}
