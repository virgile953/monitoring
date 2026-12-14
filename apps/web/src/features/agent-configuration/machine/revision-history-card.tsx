import type {
  AgentConfigurationCatalogDTO,
  AgentConfigurationRevisionDTO,
} from '@monitoring/protocol'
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
import { diffConfigValues, formatTimestamp } from '../shared'
import { ConfigChangeList } from './configuration-change-list'

export function RevisionHistoryCard({
  history,
  hasMore,
  isAdmin,
  onLoadMore,
  onRefresh,
  onDetail,
  onCompare,
  onPreviewRollback,
}: {
  history: AgentConfigurationRevisionDTO[]
  hasMore: boolean
  isAdmin: boolean
  onLoadMore: () => void
  onRefresh: () => void
  onDetail: (revision: AgentConfigurationRevisionDTO) => void
  onCompare: (revision: AgentConfigurationRevisionDTO) => void
  onPreviewRollback: (revision: number) => void
}) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base">Revision history</CardTitle>
            <CardDescription>
              Immutable configuration snapshots. Rollback creates a new revision and never modifies
              shared profiles.
            </CardDescription>
          </div>
          <Button size="sm" variant="outline" onClick={onRefresh}>
            Refresh history
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {history.length === 0 ? (
          <p className="text-xs text-muted-foreground">No revisions have been created yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className="py-1 pr-3">Rev</th>
                  <th className="py-1 pr-3">Mode</th>
                  <th className="py-1 pr-3">Action</th>
                  <th className="py-1 pr-3">Actor</th>
                  <th className="py-1 pr-3">Created</th>
                  <th className="py-1 pr-3">Digest</th>
                  <th className="py-1 pr-3">Actions</th>
                </tr>
              </thead>
              <tbody>
                {history.map((revision) => (
                  <tr key={revision.revision} className="border-t align-top">
                    <td className="py-1 pr-3 font-medium">{revision.revision}</td>
                    <td className="py-1 pr-3">{revision.mode}</td>
                    <td className="py-1 pr-3">
                      {revision.action}
                      {revision.reason ? (
                        <div className="text-muted-foreground">{revision.reason}</div>
                      ) : null}
                    </td>
                    <td className="py-1 pr-3">{revision.actorId ?? revision.actorType}</td>
                    <td className="py-1 pr-3">{formatTimestamp(revision.createdAt)}</td>
                    <td className="py-1 pr-3 font-mono">{revision.digest.slice(0, 10)}</td>
                    <td className="py-1 pr-3">
                      <div className="flex flex-wrap gap-1">
                        <Button size="sm" variant="ghost" onClick={() => onDetail(revision)}>
                          Detail
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => onCompare(revision)}>
                          Compare
                        </Button>
                        {isAdmin && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => onPreviewRollback(revision.revision)}
                          >
                            Preview rollback
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {hasMore && (
          <Button className="mt-2" size="sm" variant="outline" onClick={onLoadMore}>
            Load older revisions
          </Button>
        )}
      </CardContent>
    </Card>
  )
}

export function RevisionDetailDialog({
  revision,
  onClose,
}: {
  revision: AgentConfigurationRevisionDTO | null
  onClose: () => void
}) {
  return (
    <Dialog open={revision !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Revision {revision?.revision}</DialogTitle>
          <DialogDescription>
            {revision?.generation} · {revision?.digest}
          </DialogDescription>
        </DialogHeader>
        {revision && (
          <div className="space-y-2 text-xs">
            <div>
              Mode: <Badge variant="outline">{revision.mode}</Badge> · source {revision.source} ·
              action {revision.action}
            </div>
            <div>Previous revision: {revision.previousRevision ?? '—'}</div>
            <div>Reason: {revision.reason ?? '—'}</div>
            {revision.effectiveConfig ? (
              <pre className="max-h-64 overflow-auto rounded bg-muted p-2 font-mono text-[11px]">
                {JSON.stringify(revision.effectiveConfig, null, 2)}
              </pre>
            ) : (
              <p className="text-muted-foreground">
                Local configuration snapshot (no centralized config).
              </p>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function RevisionCompareDialog({
  revision,
  currentConfig,
  catalog,
  onClose,
}: {
  revision: AgentConfigurationRevisionDTO | null
  currentConfig: {
    appliedConfig?: unknown
    desiredConfig?: unknown
  } | null
  catalog?: AgentConfigurationCatalogDTO
  onClose: () => void
}) {
  const target = (currentConfig?.appliedConfig ??
    currentConfig?.desiredConfig ??
    null) as Parameters<typeof diffConfigValues>[1]
  return (
    <Dialog open={revision !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Compare revision {revision?.revision} with current target</DialogTitle>
          <DialogDescription>
            Field-level differences between this snapshot and the current desired/applied
            configuration.
          </DialogDescription>
        </DialogHeader>
        {revision && (
          <ConfigChangeList
            changes={diffConfigValues(revision.effectiveConfig, target)}
            catalog={catalog}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
