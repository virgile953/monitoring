import type {
  ArtifactDownloadDTO,
  SoftwareUpdateOverviewDTO,
  SoftwareUpdateReleaseDTO,
} from '@monitoring/protocol'
import { formatBytes, formatDate } from '@monitoring/shared'
import { HardDriveIcon, RefreshCwIcon, ShieldCheckIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useSoftwareUpdateActions } from './mutations'
import { DownloadStatusBadge, UpdateStatusBadge } from './update-status-badge'

export function ReleaseInventory({
  data,
  isAdmin,
}: {
  data: SoftwareUpdateOverviewDTO
  isAdmin: boolean
}) {
  const actions = useSoftwareUpdateActions()
  const [componentFilter, setComponentFilter] = useState<'all' | 'server' | 'agent'>('all')
  const [versionSearch, setVersionSearch] = useState('')
  const [selectedRelease, setSelectedRelease] = useState<SoftwareUpdateReleaseDTO | null>(null)
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null)

  const releases = useMemo(() => {
    const term = versionSearch.trim().toLowerCase()
    return data.releases.filter((release) => {
      if (componentFilter !== 'all' && release.component !== componentFilter) return false
      if (
        term &&
        !`${release.version} ${release.notes ?? ''} ${release.sourceName}`
          .toLowerCase()
          .includes(term)
      )
        return false
      return true
    })
  }, [data.releases, componentFilter, versionSearch])

  const currentSelected = selectedRelease
    ? (data.releases.find((release) => release.id === selectedRelease.id) ?? selectedRelease)
    : null

  return (
    <div className="space-y-3">
      <Card>
        <CardHeader className="flex-row flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle className="text-sm">Verified release cache</CardTitle>
            <CardDescription>
              Discovered catalog entries and cached artifacts. Operator-supplied files are read-only
              and active rollout, rollback and pinned artifacts are protected from removal.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline">
              <HardDriveIcon className="size-3" /> {formatBytes(data.cache.totalBytes)}
            </Badge>
            <Badge variant={data.cache.failedArtifacts > 0 ? 'destructive' : 'success'}>
              {data.cache.readyArtifacts} ready · {data.cache.failedArtifacts} failed
            </Badge>
            <Button
              size="sm"
              variant="outline"
              disabled={!isAdmin || actions.importLocal.isPending || data.discovery.demoMode}
              onClick={() => actions.importLocal.mutate()}
              title="Validate signed manifests in the operator artifact directory"
            >
              <RefreshCwIcon /> Import local signed artifacts
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!isAdmin || actions.enforceRetention.isPending || data.discovery.demoMode}
              onClick={() => actions.enforceRetention.mutate()}
            >
              Enforce retention ({data.cache.retention})
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 p-3 pt-0">
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-[150px]">
              <Label className="text-[10px]">Component</Label>
              <Select
                value={componentFilter}
                onValueChange={(value) => setComponentFilter(value as typeof componentFilter)}
              >
                <SelectTrigger className="h-8 text-xs" aria-label="Component filter">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All components</SelectItem>
                  <SelectItem value="server">Server</SelectItem>
                  <SelectItem value="agent">Agent</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="min-w-[180px] flex-1">
              <Label htmlFor="release-search" className="text-[10px]">
                Search releases
              </Label>
              <Input
                id="release-search"
                className="h-8 text-xs"
                placeholder="Version, source or release notes"
                value={versionSearch}
                onChange={(event) => setVersionSearch(event.target.value)}
              />
            </div>
          </div>

          {releases.length === 0 ? (
            <p className="rounded-md border border-dashed px-3 py-8 text-center text-xs text-muted-foreground">
              No release metadata for this source. Configure a signed catalog, enable local operator
              artifacts, or run Check for updates.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-xs">
                <thead className="bg-muted/40 text-left text-[10px] uppercase tracking-wider text-muted-foreground">
                  <tr>
                    <th className="px-2 py-2">Component</th>
                    <th className="px-2 py-2">Version</th>
                    <th className="px-2 py-2">Channel</th>
                    <th className="px-2 py-2">Published</th>
                    <th className="px-2 py-2">Source</th>
                    <th className="px-2 py-2">Architectures</th>
                    <th className="px-2 py-2">Download / cache</th>
                    <th className="px-2 py-2">Verification</th>
                    <th className="px-2 py-2">Machine rollback</th>
                    <th className="px-2 py-2">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {releases.map((release) => {
                    const size = release.artifacts.reduce((sum, item) => sum + item.sizeBytes, 0)
                    const ready = release.artifacts.filter((item) => item.status === 'ready').length
                    const failed = release.artifacts.filter(
                      (item) => item.status === 'failed',
                    ).length
                    return (
                      <tr key={release.id} className="border-t align-top">
                        <td className="px-2 py-2 capitalize">{release.component}</td>
                        <td className="px-2 py-2 font-mono">{release.version}</td>
                        <td className="px-2 py-2">
                          <Badge variant={release.channel === 'stable' ? 'success' : 'secondary'}>
                            {release.channel}
                          </Badge>
                        </td>
                        <td className="px-2 py-2">{formatDate(release.publishedAt)}</td>
                        <td className="px-2 py-2">
                          <div>{release.sourceName}</div>
                          <div className="font-mono text-[10px] text-muted-foreground">
                            {release.sourceRevision ?? 'unknown revision'}
                          </div>
                        </td>
                        <td className="px-2 py-2 font-mono text-[11px]">
                          {release.architectures.join(', ')} · {formatBytes(size)}
                        </td>
                        <td className="px-2 py-2">
                          <div className="flex flex-wrap gap-1">
                            {release.artifacts.map((artifact) => (
                              <span
                                key={artifact.id}
                                title={`${artifact.architecture}: ${artifact.status}`}
                              >
                                <DownloadStatusBadge status={artifact.status} />
                              </span>
                            ))}
                          </div>
                          <div className="mt-1 text-[10px] text-muted-foreground">
                            {ready} ready · {failed} failed
                          </div>
                        </td>
                        <td className="px-2 py-2">
                          {failed > 0 ? (
                            <Badge variant="destructive">Failed</Badge>
                          ) : ready > 0 ? (
                            <Badge variant="success">
                              <ShieldCheckIcon className="size-3" /> Verified
                            </Badge>
                          ) : (
                            <Badge variant="outline">Not downloaded</Badge>
                          )}
                        </td>
                        <td className="px-2 py-2">
                          {release.rollbackAvailable ? (
                            <Badge variant="outline">Available on at least one machine</Badge>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className="px-2 py-2">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setSelectedRelease(release)
                              setConfirmRemoveId(null)
                            }}
                          >
                            Inspect
                          </Button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={currentSelected !== null}
        onOpenChange={(open) => (!open ? setSelectedRelease(null) : undefined)}
      >
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
          {currentSelected ? (
            <ReleaseDetails
              release={currentSelected}
              isAdmin={isAdmin}
              demoMode={data.discovery.demoMode}
              actions={actions}
              confirmRemoveId={confirmRemoveId}
              setConfirmRemoveId={setConfirmRemoveId}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  )
}

function ReleaseDetails({
  release,
  isAdmin,
  demoMode,
  actions,
  confirmRemoveId,
  setConfirmRemoveId,
}: {
  release: SoftwareUpdateReleaseDTO
  isAdmin: boolean
  demoMode: boolean
  actions: ReturnType<typeof useSoftwareUpdateActions>
  confirmRemoveId: string | null
  setConfirmRemoveId: (id: string | null) => void
}) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {release.component} {release.version}{' '}
          <span className="font-normal text-muted-foreground">· {release.channel}</span>
        </DialogTitle>
        <DialogDescription>
          Published {formatDate(release.publishedAt)} · source {release.sourceName} · revision{' '}
          <span className="font-mono">{release.sourceRevision ?? 'unknown'}</span>
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-3 text-xs">
        <div className="grid gap-2 sm:grid-cols-3">
          <Field label="Platforms" value={release.platforms.join(', ')} />
          <Field label="Architectures" value={release.architectures.join(', ')} />
          <Field label="Minimum server" value={release.minimumServerVersion ?? '—'} />
          <Field
            label="Agent protocol range"
            value={
              release.protocolRange
                ? `v${release.protocolRange.minimum}–v${release.protocolRange.maximum}`
                : '—'
            }
          />
          <Field label="Database migration" value={release.databaseMigration ?? '—'} />
          <Field label="Release ID" value={release.releaseId} />
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {release.compatibility.serverState ? (
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Server compatibility
              </div>
              <div className="mt-1">
                <UpdateStatusBadge state={release.compatibility.serverState} />
              </div>
            </div>
          ) : null}
          {release.compatibility.agentState ? (
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Agent compatibility
              </div>
              <div className="mt-1">
                <UpdateStatusBadge state={release.compatibility.agentState} />
              </div>
            </div>
          ) : null}
        </div>
        <Section title="Release notes" text={release.notes} />
        <Section title="Upgrade considerations" text={release.upgradeNotes} />
        <Section title="Rollback considerations" text={release.rollbackNotes} />
        {release.catalog.notes ? null : (
          <p className="text-[11px] text-muted-foreground">No release notes provided.</p>
        )}

        <div>
          <div className="mb-2 font-medium">Artifacts</div>
          <div className="space-y-2">
            {release.artifacts.map((artifact) => (
              <ArtifactCard
                key={artifact.id}
                artifact={artifact}
                isAdmin={isAdmin}
                demoMode={demoMode}
                actions={actions}
                confirmRemove={confirmRemoveId === artifact.id}
                onRequestRemove={() => setConfirmRemoveId(artifact.id)}
                onCancelRemove={() => setConfirmRemoveId(null)}
              />
            ))}
          </div>
        </div>
      </div>
    </>
  )
}

function Section({ title, text }: { title: string; text: string | null }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{title}</div>
      <div className="mt-1 whitespace-pre-wrap rounded-md border bg-muted/30 p-2 text-[11px]">
        {text?.trim() || 'None provided.'}
      </div>
    </div>
  )
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="mt-0.5 break-words font-mono text-[11px]">{value}</div>
    </div>
  )
}

function ArtifactCard({
  artifact,
  isAdmin,
  demoMode,
  actions,
  confirmRemove,
  onRequestRemove,
  onCancelRemove,
}: {
  artifact: ArtifactDownloadDTO
  isAdmin: boolean
  demoMode: boolean
  actions: ReturnType<typeof useSoftwareUpdateActions>
  confirmRemove: boolean
  onRequestRemove: () => void
  onCancelRemove: () => void
}) {
  const busy =
    actions.download.isPending ||
    actions.cancel.isPending ||
    actions.retry.isPending ||
    actions.verify.isPending ||
    actions.pin.isPending ||
    actions.remove.isPending
  return (
    <div className="rounded-md border p-2.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[11px]">{artifact.artifactName}</span>
            <Badge variant="outline">{artifact.architecture}</Badge>
            <DownloadStatusBadge status={artifact.status} />
            {artifact.operatorSupplied ? (
              <Badge variant="secondary">Operator-supplied · read-only</Badge>
            ) : null}
            {artifact.pinned ? <Badge variant="warning">Pinned</Badge> : null}
          </div>
          <div className="mt-1 text-[11px] text-muted-foreground">
            {formatBytes(artifact.sizeBytes)} · attempts {artifact.attempts}
            {artifact.status === 'downloading' ||
            artifact.status === 'queued' ||
            artifact.status === 'verifying'
              ? ` · ${artifact.percent}% (${formatBytes(artifact.bytesDownloaded)})`
              : ''}
          </div>
          <div className="mt-1 break-all font-mono text-[10px] text-muted-foreground">
            sha256 {artifact.checksum}
          </div>
          {artifact.cacheFilePath ? (
            <div className="mt-0.5 font-mono text-[10px] text-muted-foreground">
              cache: {artifact.cacheFilePath}
            </div>
          ) : null}
          {artifact.error ? (
            <p role="alert" className="mt-1 text-[11px] text-destructive">
              {artifact.error}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {artifact.status === 'available' || artifact.status === 'removed' ? (
            <Button
              size="sm"
              disabled={!isAdmin || busy || demoMode}
              title={demoMode ? 'Real downloads are disabled in demonstration mode' : undefined}
              onClick={() => actions.download.mutate(artifact.id)}
            >
              Download
            </Button>
          ) : null}
          {artifact.status === 'queued' ||
          artifact.status === 'downloading' ||
          artifact.status === 'verifying' ? (
            <Button
              size="sm"
              variant="outline"
              disabled={!isAdmin || busy}
              onClick={() => actions.cancel.mutate(artifact.id)}
            >
              Cancel
            </Button>
          ) : null}
          {artifact.status === 'failed' ? (
            <Button
              size="sm"
              variant="outline"
              disabled={!isAdmin || busy || demoMode}
              onClick={() => actions.retry.mutate(artifact.id)}
            >
              Retry
            </Button>
          ) : null}
          {artifact.status === 'ready' ? (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={!isAdmin || busy}
                onClick={() => actions.verify.mutate(artifact.id)}
              >
                Verify
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!isAdmin || busy}
                onClick={() => actions.pin.mutate({ id: artifact.id, pinned: !artifact.pinned })}
              >
                {artifact.pinned ? 'Unpin' : 'Pin'}
              </Button>
              {!artifact.operatorSupplied ? (
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={!isAdmin || busy || artifact.pinned}
                  onClick={onRequestRemove}
                >
                  Remove
                </Button>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
      {confirmRemove ? (
        <div className="mt-2 rounded-md border border-destructive/40 bg-destructive/10 p-2 text-[11px]">
          <p>
            Remove this cached artifact? Active rollouts, deployments and rollback targets are
            protected. Removing it means machines needing this release must download or import it
            again before a rollout.
          </p>
          <div className="mt-2 flex gap-2">
            <Button
              size="sm"
              variant="destructive"
              disabled={actions.remove.isPending}
              onClick={() => {
                actions.remove.mutate(artifact.id)
                onCancelRemove()
              }}
            >
              Confirm removal
            </Button>
            <Button size="sm" variant="ghost" onClick={onCancelRemove}>
              Keep artifact
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
