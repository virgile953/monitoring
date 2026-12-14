import type {
  AgentConfigurationOverviewDTO,
  AgentConfigurationProfileDTO,
  BulkConfigurationAction,
  BulkConfigurationApplyDTO,
  BulkConfigurationPreviewDTO,
  MachineConfigurationSummaryDTO,
} from '@monitoring/protocol'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { RefreshCwIcon, SearchIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { EmptyState, ErrorState, LoadingState, PageHeader } from '@/components/page'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ApiError, api, queryKeys } from '@/lib/api'
import { useSessionQuery } from '@/lib/session'
import { SettingsTabs } from '@/pages/settings/settings-layout'
import { AgentConfigurationNav, ViewerNotice } from './nav'
import { PreviewSummary } from './preview'
import {
  DELIVERY_DESCRIPTIONS,
  DELIVERY_LABELS,
  errorMessage,
  formatTimestamp,
  isConflict,
  StatusBadge,
} from './shared'

type BulkActionKind =
  | 'set-mode-managed'
  | 'set-mode-local'
  | 'assign-profile'
  | 'remove-profile'
  | 'reset-overrides'
  | 'retry'

const STATUS_FILTERS = [
  'all',
  'synchronized',
  'limited',
  'pending',
  'offline-pending',
  'rejected',
  'out-of-sync',
  'unsupported',
  'local',
] as const

function statusGroup(status: MachineConfigurationSummaryDTO['deliveryStatus']): string {
  if (status === 'pending-reconnect') return 'offline-pending'
  if (status === 'pending' || status === 'delivering' || status === 'awaiting-ack') return 'pending'
  return status
}

function toAction(
  kind: BulkActionKind,
  profileId: string,
  reason: string,
): BulkConfigurationAction {
  const base = reason.trim() ? { reason: reason.trim() } : {}
  switch (kind) {
    case 'set-mode-managed':
      return { type: 'set-mode', mode: 'managed', ...base }
    case 'set-mode-local':
      return { type: 'set-mode', mode: 'local', ...base }
    case 'assign-profile':
      return { type: 'assign-profile', profileId, ...base }
    case 'remove-profile':
      return { type: 'remove-profile', ...base }
    case 'reset-overrides':
      return { type: 'reset-overrides', ...base }
    case 'retry':
      return { type: 'retry', ...base }
  }
}

export function AgentConfigurationOverviewPage() {
  const queryClient = useQueryClient()
  const session = useSessionQuery()
  const isAdmin = session.data?.user.role === 'admin'
  const overview = useQuery({
    queryKey: queryKeys.agentConfiguration.overview,
    queryFn: () => api.get<AgentConfigurationOverviewDTO>('/agent-configuration/overview'),
    refetchInterval: 15_000,
  })
  const profiles = useQuery({
    queryKey: queryKeys.agentConfiguration.profiles,
    queryFn: () =>
      api.get<{ profiles: AgentConfigurationProfileDTO[] }>('/agent-configuration/profiles'),
  })

  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<string>('all')
  const [ownershipFilter, setOwnershipFilter] = useState<string>('all')
  const [profileFilter, setProfileFilter] = useState<string>('all')
  const [platformFilter, setPlatformFilter] = useState<string>('all')
  const [sortBy, setSortBy] = useState<'name' | 'status' | 'profile' | 'revision'>('name')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [actionKind, setActionKind] = useState<BulkActionKind>('set-mode-managed')
  const [actionProfileId, setActionProfileId] = useState('')
  const [reason, setReason] = useState('')
  const [preview, setPreview] = useState<BulkConfigurationPreviewDTO | null>(null)
  const [applied, setApplied] = useState<BulkConfigurationApplyDTO | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)

  const machines = overview.data?.machines ?? []
  const platforms = useMemo(
    () => [...new Set(machines.map((row) => row.platform.os ?? 'Unknown'))].sort(),
    [machines],
  )
  const visible = useMemo(() => {
    const term = search.trim().toLowerCase()
    const rows = machines.filter((row) => {
      if (
        term &&
        !`${row.machineName} ${row.hostname} ${row.machineId} ${row.profileName ?? ''}`
          .toLowerCase()
          .includes(term)
      )
        return false
      if (statusFilter !== 'all' && statusGroup(row.deliveryStatus) !== statusFilter) return false
      if (ownershipFilter !== 'all' && row.ownership !== ownershipFilter) return false
      if (profileFilter === 'none' && row.profileId !== null) return false
      if (profileFilter !== 'all' && profileFilter !== 'none' && row.profileId !== profileFilter)
        return false
      if (platformFilter !== 'all' && (row.platform.os ?? 'Unknown') !== platformFilter)
        return false
      return true
    })
    return rows.sort((left, right) => {
      if (sortBy === 'status')
        return DELIVERY_LABELS[left.deliveryStatus].localeCompare(
          DELIVERY_LABELS[right.deliveryStatus],
        )
      if (sortBy === 'profile')
        return (left.profileName ?? '').localeCompare(right.profileName ?? '')
      if (sortBy === 'revision') return right.desiredRevision - left.desiredRevision
      return left.machineName.localeCompare(right.machineName)
    })
  }, [machines, search, statusFilter, ownershipFilter, profileFilter, platformFilter, sortBy])

  if (overview.isLoading) return <LoadingState />
  if (overview.error || !overview.data)
    return <ErrorState error={overview.error} onRetry={() => overview.refetch()} />

  const data = overview.data
  const profileList = profiles.data?.profiles ?? []
  const selectedIds = visible
    .filter((row) => selected.has(row.machineId))
    .map((row) => row.machineId)
  const allVisibleSelected =
    visible.length > 0 && visible.every((row) => selected.has(row.machineId))

  function toggle(id: string) {
    setPreview(null)
    setApplied(null)
    setError(null)
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleAll() {
    setPreview(null)
    setApplied(null)
    setSelected((current) => {
      const next = new Set(current)
      if (allVisibleSelected) for (const row of visible) next.delete(row.machineId)
      else for (const row of visible) next.add(row.machineId)
      return next
    })
  }

  async function previewBulk() {
    if (selectedIds.length === 0) return
    if (actionKind === 'assign-profile' && !actionProfileId) {
      setError(new Error('Choose a profile to assign.'))
      return
    }
    setBusy(true)
    setError(null)
    setApplied(null)
    try {
      const action = toAction(actionKind, actionProfileId, reason)
      const result = await api.post<BulkConfigurationPreviewDTO>(
        '/agent-configuration/bulk/preview',
        {
          machineIds: selectedIds,
          action,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        },
      )
      setPreview(result)
    } catch (caught) {
      setPreview(null)
      setError(caught)
    } finally {
      setBusy(false)
    }
  }

  async function applyBulk() {
    if (!preview) return
    setBusy(true)
    setError(null)
    try {
      const action = toAction(actionKind, actionProfileId, reason)
      const result = await api.post<BulkConfigurationApplyDTO>('/agent-configuration/bulk/apply', {
        machineIds: preview.machineIds,
        action,
        previewFingerprint: preview.fingerprint,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      })
      setApplied(result)
      setPreview(null)
      const needsFollowUp = new Set(
        result.results
          .filter((entry) => entry.status === 'error' || entry.status === 'skipped')
          .map((entry) => entry.machineId),
      )
      setSelected(needsFollowUp)
      void queryClient.invalidateQueries({ queryKey: queryKeys.agentConfiguration.all })
      if (result.summary.errors > 0 || result.summary.skipped > 0) {
        toast.message('Bulk action partially completed', {
          description: `${result.summary.changed} changed, ${result.summary.unchanged} unchanged, ${result.summary.skipped} skipped, ${result.summary.errors} failed.`,
        })
      } else if (result.summary.changed > 0) {
        toast.success(
          `Updated ${result.summary.changed} machine${result.summary.changed === 1 ? '' : 's'}`,
        )
      } else {
        toast.message('No machines needed changes')
      }
    } catch (caught) {
      setError(caught)
    } finally {
      setBusy(false)
    }
  }

  function summaryCard(label: string, value: number, filter?: string) {
    return (
      <button
        type="button"
        onClick={() => filter && setStatusFilter(filter)}
        className={`rounded-lg border p-3 text-left transition-colors hover:bg-muted/50 ${filter && statusFilter === filter ? 'border-primary/60 bg-primary/5' : ''}`}
      >
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
        <div className="mt-1 text-xl font-semibold">{value}</div>
      </button>
    )
  }

  return (
    <div>
      <PageHeader
        title="Agent configuration"
        description="Centrally manage monitoring intervals, collectors and machine profiles. Local installation configuration such as server URL, credentials and TLS stays on each agent and is never editable here."
      />
      <SettingsTabs active="agent-configuration" />
      <AgentConfigurationNav active="overview" />
      {!isAdmin && (
        <div className="mb-4">
          <ViewerNotice
            isAdmin={isAdmin}
            message="Viewers can inspect effective configuration, synchronization state and history. Changing configuration requires an administrator account."
          />
        </div>
      )}

      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
        {summaryCard('Managed', data.summary.managed, 'all')}
        {summaryCard('Synchronized', data.summary.synchronized, 'synchronized')}
        {summaryCard('Limited', data.summary.limited, 'limited')}
        {summaryCard('Pending / applying', data.summary.pending + data.summary.applying, 'pending')}
        {summaryCard('Offline pending', data.summary.offlinePending, 'offline-pending')}
        {summaryCard('Rejected', data.summary.rejected, 'rejected')}
        {summaryCard('Out of sync', data.summary.outOfSync, 'out-of-sync')}
        {summaryCard(
          'Unsupported / local',
          data.summary.unsupported + data.summary.local,
          'unsupported',
        )}
      </div>

      <Card className="mb-4">
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center justify-between gap-2 text-sm">
            <span>Machines</span>
            <Button size="sm" variant="outline" onClick={() => overview.refetch()}>
              <RefreshCwIcon className="size-3.5" /> Refresh
            </Button>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="mb-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-6">
            <div className="relative lg:col-span-2">
              <SearchIcon className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
              <Input
                aria-label="Search machines"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search machines, hosts, profiles…"
                className="pl-8"
              />
            </div>
            <select
              aria-label="Filter by synchronization status"
              className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
            >
              {STATUS_FILTERS.map((value) => (
                <option key={value} value={value}>
                  {value === 'all'
                    ? 'All statuses'
                    : value === 'offline-pending'
                      ? 'Offline — pending delivery'
                      : value === 'pending'
                        ? 'Pending / applying'
                        : value.charAt(0).toUpperCase() + value.slice(1)}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by ownership"
              className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              value={ownershipFilter}
              onChange={(event) => setOwnershipFilter(event.target.value)}
            >
              <option value="all">All ownership</option>
              <option value="managed">Centrally managed</option>
              <option value="local">Locally configured</option>
            </select>
            <select
              aria-label="Filter by profile"
              className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              value={profileFilter}
              onChange={(event) => setProfileFilter(event.target.value)}
            >
              <option value="all">All profiles</option>
              <option value="none">No profile</option>
              {profileList.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by platform"
              className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              value={platformFilter}
              onChange={(event) => setPlatformFilter(event.target.value)}
            >
              <option value="all">All platforms</option>
              {platforms.map((platform) => (
                <option key={platform} value={platform}>
                  {platform}
                </option>
              ))}
            </select>
            <select
              aria-label="Sort machines"
              className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              value={sortBy}
              onChange={(event) => setSortBy(event.target.value as typeof sortBy)}
            >
              <option value="name">Sort by name</option>
              <option value="status">Sort by status</option>
              <option value="profile">Sort by profile</option>
              <option value="revision">Sort by desired revision</option>
            </select>
          </div>

          {visible.length === 0 ? (
            <EmptyState title="No machines match" description="Adjust the search or filters." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[980px] text-left text-xs">
                <thead className="border-b text-[10px] uppercase tracking-wider text-muted-foreground">
                  <tr>
                    {isAdmin && (
                      <th className="w-8 py-2">
                        <input
                          type="checkbox"
                          aria-label="Select all visible machines"
                          className="size-4 accent-primary"
                          checked={allVisibleSelected}
                          onChange={toggleAll}
                        />
                      </th>
                    )}
                    <th className="py-2">Machine</th>
                    <th className="py-2">Platform / agent</th>
                    <th className="py-2">Ownership</th>
                    <th className="py-2">Profile</th>
                    <th className="py-2">Desired</th>
                    <th className="py-2">Applied</th>
                    <th className="py-2">Status</th>
                    <th className="py-2">Last applied</th>
                    <th className="py-2">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((row) => (
                    <tr key={row.machineId} className="border-b last:border-0">
                      {isAdmin && (
                        <td className="py-2">
                          <input
                            type="checkbox"
                            aria-label={`Select ${row.machineName}`}
                            className="size-4 accent-primary"
                            checked={selected.has(row.machineId)}
                            onChange={() => toggle(row.machineId)}
                          />
                        </td>
                      )}
                      <td className="py-2 pr-2">
                        <Link
                          to="/machines/$machineId"
                          params={{ machineId: row.machineId }}
                          className="font-medium hover:underline"
                        >
                          {row.machineName}
                        </Link>
                        <div className="text-[10px] text-muted-foreground">
                          {row.hostname || row.machineId}
                        </div>
                      </td>
                      <td className="py-2 pr-2 text-[11px] text-muted-foreground">
                        <div>
                          {row.platform.os ?? 'Unknown OS'} · {row.platform.architecture ?? '—'}
                        </div>
                        <div>
                          Agent {row.agentVersion ?? 'unknown'}
                          {row.protocolVersion ? ` · protocol ${row.protocolVersion}` : ''}
                        </div>
                      </td>
                      <td className="py-2 pr-2">
                        <Badge variant={row.ownership === 'managed' ? 'default' : 'secondary'}>
                          {row.ownership === 'managed' ? 'Managed' : 'Local'}
                        </Badge>
                      </td>
                      <td className="py-2 pr-2">
                        {row.profileName ?? <span className="text-muted-foreground">None</span>}
                      </td>
                      <td className="py-2 pr-2 tabular-nums">
                        {row.desiredRevision > 0 ? `r${row.desiredRevision}` : '—'}
                      </td>
                      <td className="py-2 pr-2 tabular-nums">
                        {row.appliedRevision != null ? `r${row.appliedRevision}` : '—'}
                      </td>
                      <td className="py-2 pr-2">
                        <StatusBadge status={row.deliveryStatus} />
                        {row.lastFailureCode && (
                          <div className="mt-0.5 text-[10px] text-destructive">
                            {row.lastFailureCode}
                          </div>
                        )}
                      </td>
                      <td className="py-2 pr-2 text-[11px] text-muted-foreground">
                        {formatTimestamp(row.appliedAt)}
                      </td>
                      <td className="py-2">
                        <Button asChild size="sm" variant="outline">
                          <Link to="/machines/$machineId" params={{ machineId: row.machineId }}>
                            Inspect
                          </Link>
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {isAdmin && (
        <Card className="mb-4">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Bulk configuration</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-xs text-muted-foreground">
              Select machines above, preview the server-side per-machine outcome, then confirm.
              Unsupported, invalid or locally incompatible machines are skipped and reported
              individually.
            </p>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <Label htmlFor="bulk-action" className="text-xs">
                  Action
                </Label>
                <select
                  id="bulk-action"
                  className="mt-1 h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                  value={actionKind}
                  onChange={(event) => {
                    setActionKind(event.target.value as BulkActionKind)
                    setPreview(null)
                    setApplied(null)
                  }}
                >
                  <option value="set-mode-managed">Centralize (managed)</option>
                  <option value="set-mode-local">Return to local configuration</option>
                  <option value="assign-profile">Assign profile</option>
                  <option value="remove-profile">Remove profile</option>
                  <option value="reset-overrides">Reset machine overrides</option>
                  <option value="retry">Retry delivery</option>
                </select>
              </div>
              {actionKind === 'assign-profile' && (
                <div>
                  <Label htmlFor="bulk-profile" className="text-xs">
                    Profile
                  </Label>
                  <select
                    id="bulk-profile"
                    className="mt-1 h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                    value={actionProfileId}
                    onChange={(event) => setActionProfileId(event.target.value)}
                  >
                    <option value="">Choose a profile…</option>
                    {profileList.map((profile) => (
                      <option key={profile.id} value={profile.id}>
                        {profile.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div className="sm:col-span-2">
                <Label htmlFor="bulk-reason" className="text-xs">
                  Reason (optional)
                </Label>
                <Input
                  id="bulk-reason"
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  maxLength={500}
                  placeholder="Recorded in revision history"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={busy || selectedIds.length === 0}
                onClick={() => void previewBulk()}
              >
                {busy ? 'Working…' : `Preview (${selectedIds.length} selected)`}
              </Button>
              {preview && (
                <Button size="sm" disabled={busy} onClick={() => void applyBulk()}>
                  Confirm and apply
                </Button>
              )}
              {selected.size > 0 && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setSelected(new Set())
                    setPreview(null)
                    setApplied(null)
                  }}
                >
                  Clear selection
                </Button>
              )}
            </div>
            {error !== null && (
              <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-xs">
                <div className="font-medium text-destructive">{errorMessage(error)}</div>
                {isConflict(error) && (
                  <div className="mt-1 text-muted-foreground">
                    The fleet changed since you started. Reload the latest state, then preview again
                    without losing your action selection.
                    <Button
                      size="sm"
                      variant="outline"
                      className="ml-2"
                      onClick={() => {
                        setError(null)
                        setPreview(null)
                        void overview.refetch()
                        void profiles.refetch()
                      }}
                    >
                      Reload latest
                    </Button>
                  </div>
                )}
              </div>
            )}
            {preview && (
              <div className="space-y-3 rounded-md border p-3">
                <PreviewSummary summary={{ ...preview.summary, invalid: preview.summary.errors }} />
                <div className="max-h-64 overflow-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="text-[10px] uppercase text-muted-foreground">
                      <tr>
                        <th className="py-1">Machine</th>
                        <th className="py-1">Result</th>
                        <th className="py-1">Detail</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.results.map((entry) => (
                        <tr key={entry.machineId} className="border-t">
                          <td className="py-1 pr-2">{entry.machineName}</td>
                          <td className="py-1 pr-2">
                            <Badge
                              variant={
                                entry.status === 'changed'
                                  ? 'success'
                                  : entry.status === 'error'
                                    ? 'destructive'
                                    : entry.status === 'skipped'
                                      ? 'warning'
                                      : 'secondary'
                              }
                            >
                              {entry.status}
                            </Badge>
                          </td>
                          <td className="py-1 text-muted-foreground">
                            {entry.message ??
                              entry.preview.validationIssues[0]?.message ??
                              (entry.preview.changes.length
                                ? `${entry.preview.changes.length} field change(s)`
                                : 'No changes')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Offline machines will receive the latest revision when they reconnect.
                  Skipped/error entries are never applied and never reported as successful.
                </p>
              </div>
            )}
            {applied && (
              <div className="rounded-md border p-3 text-xs">
                <div className="font-medium">
                  Applied: {applied.summary.changed} changed · {applied.summary.unchanged} unchanged
                  · {applied.summary.skipped} skipped · {applied.summary.errors} failed
                </div>
                <div className="mt-2 max-h-56 overflow-auto">
                  <table className="w-full text-left text-xs">
                    <tbody>
                      {applied.results.map((entry) => (
                        <tr key={entry.machineId} className="border-t">
                          <td className="py-1 pr-2">{entry.machineName}</td>
                          <td className="py-1 pr-2">{entry.status}</td>
                          <td className="py-1 text-muted-foreground">
                            {entry.message ??
                              entry.code ??
                              (entry.preview.changes.length
                                ? `${entry.preview.changes.length} field change(s)`
                                : '')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <p className="text-[11px] text-muted-foreground">
        Delivery statuses:{' '}
        {Object.entries(DELIVERY_LABELS)
          .map(
            ([key, label]) =>
              `${key} — ${label} (${DELIVERY_DESCRIPTIONS[key as keyof typeof DELIVERY_DESCRIPTIONS]})`,
          )
          .join('; ')}
        . Legacy agents that do not advertise monitoring_config.v1 are shown as Unsupported and keep
        their local configuration.
      </p>
      <ApiErrorBoundary error={error} />
    </div>
  )
}

function ApiErrorBoundary({ error }: { error: unknown }) {
  if (!(error instanceof ApiError) || !error.code) return null
  return <span className="sr-only">{error.code}</span>
}
