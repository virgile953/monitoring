import type {
  AgentConfigurationCatalogDTO,
  AgentConfigurationProfileDTO,
  AgentConfigurationRevisionDTO,
  AgentConfigurationRevisionsDTO,
  ConfigFieldChangeDTO,
  MachineConfigurationDTO,
  MachineConfigurationPreviewDTO,
  MonitoringConfigPatch,
} from '@monitoring/protocol'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { ErrorState, LoadingState } from '@/components/page'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { api, queryKeys } from '@/lib/api'
import { ViewerNotice } from './nav'
import { MachinePreviewCard, PreviewSummary } from './preview'
import { type SettingsDraft, SettingsEditor } from './settings-editor'
import {
  changeSummary,
  diffConfigValues,
  errorMessage,
  fieldLabel,
  formatDurationMs,
  formatTimestamp,
  isConflict,
  overrideFieldNames,
  StatusBadge,
} from './shared'

interface MachineConfigurationPanelProps {
  machine: { id: string; displayName: string; hostname: string; status: string }
  isAdmin: boolean
}

interface PreviewEnvelope {
  fingerprint: string
  generatedAt: number
  expiresAt: number
  preview: MachineConfigurationPreviewDTO
  machines: MachineConfigurationPreviewDTO[]
}

interface UpdateResult {
  configuration: MachineConfigurationDTO
  changed: boolean
  revision?: number | null
  preview?: MachineConfigurationPreviewDTO
}

function humanizeField(field: string, catalog?: AgentConfigurationCatalogDTO): string {
  return fieldLabel(field, catalog)
}

function ConfigChangeList({
  changes,
  catalog,
}: {
  changes: ConfigFieldChangeDTO[]
  catalog?: AgentConfigurationCatalogDTO
}) {
  if (changes.length === 0) {
    return <p className="text-xs text-muted-foreground">No effective configuration differences.</p>
  }
  return (
    <ul className="space-y-1 text-xs">
      {changes.map((change) => (
        <li key={change.field} className="rounded border px-2 py-1">
          <span className="font-medium">{humanizeField(change.field, catalog)}</span>{' '}
          <span className="text-muted-foreground">{changeSummary(change)}</span>
        </li>
      ))}
    </ul>
  )
}

export function MachineConfigurationPanel({ machine, isAdmin }: MachineConfigurationPanelProps) {
  const queryClient = useQueryClient()
  const configKey = queryKeys.agentConfiguration.machine(machine.id)
  const [profileDraft, setProfileDraft] = useState<string>('__unchanged__')
  const [overrideDraft, setOverrideDraft] = useState<SettingsDraft>({
    settings: {},
    resetFields: [],
  })
  const [overrideDirty, setOverrideDirty] = useState(false)
  const [preview, setPreview] = useState<PreviewEnvelope | null>(null)
  const [previewAction, setPreviewAction] = useState<
    | { kind: 'override'; proposal: Record<string, unknown> }
    | { kind: 'ownership'; mode: 'managed' | 'local'; proposal: Record<string, unknown> }
    | { kind: 'profile'; proposal: Record<string, unknown> }
    | { kind: 'rollback'; revision: number }
    | null
  >(null)
  const [history, setHistory] = useState<AgentConfigurationRevisionDTO[]>([])
  const [historyCursor, setHistoryCursor] = useState<number | null>(null)
  const [historyHasMore, setHistoryHasMore] = useState(false)
  const [detailRevision, setDetailRevision] = useState<AgentConfigurationRevisionDTO | null>(null)
  const [compareRevision, setCompareRevision] = useState<AgentConfigurationRevisionDTO | null>(null)
  const [mutationError, setMutationError] = useState<string | null>(null)
  const [retrying, setRetrying] = useState(false)

  const catalogQuery = useQuery({
    queryKey: queryKeys.agentConfiguration.catalog,
    queryFn: () => api.get<AgentConfigurationCatalogDTO>('/agent-configuration/catalog'),
    staleTime: 60_000,
  })
  const configQuery = useQuery({
    queryKey: configKey,
    queryFn: () => api.get<MachineConfigurationDTO>(`/machines/${machine.id}/configuration`),
    refetchInterval: 15_000,
  })
  const profilesQuery = useQuery({
    queryKey: queryKeys.agentConfiguration.profiles,
    queryFn: () =>
      api.get<{ profiles: AgentConfigurationProfileDTO[] }>('/agent-configuration/profiles'),
  })
  const revisionsQuery = useQuery({
    queryKey: queryKeys.agentConfiguration.revisions(machine.id),
    queryFn: () =>
      api.get<AgentConfigurationRevisionsDTO>(
        `/machines/${machine.id}/configuration/revisions?limit=10`,
      ),
  })

  const catalog = catalogQuery.data
  const config = configQuery.data
  const activeProfiles = profilesQuery.data?.profiles ?? []

  useEffect(() => {
    if (revisionsQuery.data) {
      setHistory(revisionsQuery.data.items)
      setHistoryCursor(revisionsQuery.data.nextBefore)
      setHistoryHasMore(revisionsQuery.data.hasMore)
    }
  }, [revisionsQuery.data])

  const configMachineId = config?.machineId
  const configProfileId = config?.profileId
  const configVersion = config?.version
  useEffect(() => {
    if (configMachineId === undefined || configVersion === undefined) return
    setProfileDraft(configProfileId ?? '__none__')
    setOverrideDraft({ settings: {}, resetFields: [] })
    setOverrideDirty(false)
  }, [configMachineId, configProfileId, configVersion])

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.agentConfiguration.all })
    void queryClient.invalidateQueries({ queryKey: configKey })
    void queryClient.invalidateQueries({
      queryKey: queryKeys.agentConfiguration.revisions(machine.id),
    })
  }

  const previewMutation = useMutation({
    mutationFn: async (action: NonNullable<typeof previewAction>) => {
      if (action.kind === 'rollback') {
        const result = await api.post<PreviewEnvelope>(
          `/machines/${machine.id}/configuration/preview`,
          { rollbackToRevision: action.revision },
        )
        setPreviewAction(action)
        return result
      }
      const result = await api.post<PreviewEnvelope>(
        `/machines/${machine.id}/configuration/preview`,
        action.proposal,
      )
      setPreviewAction(action)
      return result
    },
    onSuccess: (result) => {
      setPreview(result)
      setMutationError(null)
    },
    onError: (error) => setMutationError(errorMessage(error)),
  })

  const applyMutation = useMutation({
    mutationFn: async () => {
      if (!config || !preview || !previewAction) throw new Error('Preview the change first')
      if (previewAction.kind === 'rollback') {
        return api.post<UpdateResult>(`/machines/${machine.id}/configuration/rollback`, {
          revision: previewAction.revision,
          expectedVersion: config.version,
          previewFingerprint: preview.fingerprint,
          reason: 'Dashboard rollback',
        })
      }
      return api.patch<UpdateResult>(`/machines/${machine.id}/configuration`, {
        ...previewAction.proposal,
        expectedVersion: config.version,
        previewFingerprint: preview.fingerprint,
        reason: 'Dashboard machine configuration update',
      })
    },
    onSuccess: (result) => {
      toast.success(
        result.changed
          ? `Configuration saved${result.revision ? ` as revision ${result.revision}` : ''}. Waiting for agent acknowledgment.`
          : 'No effective change; configuration version metadata updated.',
      )
      setPreview(null)
      setPreviewAction(null)
      setMutationError(null)
      invalidate()
    },
    onError: (error) => {
      setMutationError(errorMessage(error))
      if (isConflict(error)) {
        void configQuery.refetch()
      }
    },
  })

  const requestPreview = (action: NonNullable<typeof previewAction>) => {
    if (!isAdmin) return
    setMutationError(null)
    previewMutation.mutate(action)
  }

  const handlePreviewOverrides = () => {
    if (!config || !isAdmin) return
    requestPreview({
      kind: 'override',
      proposal: {
        overrides: overrideDraft.settings,
        resetOverrides: overrideDraft.resetFields,
      },
    })
  }

  const handleProfileChange = (value: string) => {
    setProfileDraft(value)
    if (!isAdmin || value === '__unchanged__') return
    requestPreview({
      kind: 'profile',
      proposal: { profileId: value === '__none__' ? null : value },
    })
  }

  const requestOwnership = (mode: 'managed' | 'local') => {
    requestPreview({ kind: 'ownership', mode, proposal: { mode } })
  }

  const handleRetry = async (renewGeneration: boolean) => {
    if (!isAdmin || !config) return
    setRetrying(true)
    setMutationError(null)
    try {
      const result = await api.post<{ configuration: MachineConfigurationDTO; changed: boolean }>(
        `/machines/${machine.id}/configuration/retry`,
        {
          expectedVersion: config.version,
          renewGeneration,
          reason: renewGeneration ? 'Renew configuration generation' : 'Manual delivery retry',
        },
      )
      toast.success(result.changed ? 'Delivery retry queued' : 'Retry requested')
      invalidate()
    } catch (error) {
      setMutationError(errorMessage(error))
      if (isConflict(error)) void configQuery.refetch()
    } finally {
      setRetrying(false)
    }
  }

  const loadMoreHistory = async () => {
    if (!historyHasMore || historyCursor === null) return
    try {
      const page = await api.get<AgentConfigurationRevisionsDTO>(
        `/machines/${machine.id}/configuration/revisions?limit=10&before=${historyCursor}`,
      )
      setHistory((current) => [
        ...current,
        ...page.items.filter(
          (item) => !current.some((existing) => existing.revision === item.revision),
        ),
      ])
      setHistoryCursor(page.nextBefore)
      setHistoryHasMore(page.hasMore)
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  const overridesDisplay = useMemo(() => config?.overrides ?? {}, [config?.overrides])

  if (configQuery.isLoading || catalogQuery.isLoading) return <LoadingState />
  if (configQuery.error || !config) {
    return <ErrorState error={configQuery.error} onRetry={() => configQuery.refetch()} />
  }
  const data = config
  const previewConfig = preview?.preview ?? null

  return (
    <div className="space-y-4">
      {!isAdmin && (
        <ViewerNotice
          isAdmin={isAdmin}
          message="You are viewing the machine configuration in read-only mode. An administrator can centralize, edit, retry or roll back configuration."
        />
      )}
      {mutationError && (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm">
          <div className="font-medium text-destructive">{mutationError}</div>
          {isAdmin && (
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => previewAction && requestPreview(previewAction)}
              >
                Preview again
              </Button>
              <Button size="sm" variant="ghost" onClick={() => configQuery.refetch()}>
                Refresh current version
              </Button>
            </div>
          )}
        </div>
      )}

      <Card>
        <CardHeader className="pb-2">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle className="text-base">Ownership and delivery</CardTitle>
              <CardDescription>
                Local configuration on the machine is never overwritten. Centralized configuration
                is stored as a separate overlay and restored to local behavior when returned to
                local mode.
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline">
                {data.ownership === 'managed' ? 'Centrally managed' : 'Locally configured'}
              </Badge>
              <StatusBadge status={data.deliveryStatus} />
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {!data.supportsManagement && (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
              This agent does not advertise <code>monitoring_config.v1</code>. It is not marked
              synchronized and will not receive centralized configuration. Upgrade the agent to
              manage it centrally.
            </div>
          )}
          <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-xs text-muted-foreground">Profile</dt>
              <dd className="font-medium">{data.profileName ?? 'None (global defaults)'}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Desired revision</dt>
              <dd className="font-medium">
                {data.desiredRevision > 0 ? data.desiredRevision : '—'}
                {data.desiredRevision > 0 && (
                  <span className="ml-2 font-mono text-[10px] text-muted-foreground">
                    {data.generation.slice(0, 8)} · {data.desiredDigest?.slice(0, 8)}
                  </span>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Applied revision</dt>
              <dd className="font-medium">
                {data.appliedRevision ?? '—'}
                {data.appliedAt ? (
                  <span className="ml-2 text-xs text-muted-foreground">
                    {formatTimestamp(data.appliedAt)}
                  </span>
                ) : null}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Last acknowledged</dt>
              <dd className="font-medium">
                {data.lastAckAt ? formatTimestamp(data.lastAckAt) : 'Never'}
              </dd>
            </div>
          </dl>
          {(data.lastFailureCode || data.retryCount > 0) && (
            <div className="rounded border p-2 text-xs">
              {data.lastFailureCode && (
                <div>
                  <span className="font-medium">Last failure:</span>{' '}
                  <code>{data.lastFailureCode}</code>
                  {data.lastFailureRevision ? ` (revision ${data.lastFailureRevision})` : ''}
                  {data.lastFailureAt ? ` · ${formatTimestamp(data.lastFailureAt)}` : ''}
                </div>
              )}
              {data.retryCount > 0 && (
                <div className="text-muted-foreground">
                  Delivery attempts: {data.retryCount}
                  {data.nextRetryAt ? ` · next retry ${formatTimestamp(data.nextRetryAt)}` : ''}
                </div>
              )}
              {data.lastAttemptAt && (
                <div className="text-muted-foreground">
                  Last attempt: {formatTimestamp(data.lastAttemptAt)}
                </div>
              )}
            </div>
          )}
          {isAdmin && (
            <div className="flex flex-wrap gap-2">
              {data.ownership === 'local' ? (
                <Button
                  size="sm"
                  disabled={!data.supportsManagement || previewMutation.isPending}
                  onClick={() => requestOwnership('managed')}
                >
                  Centralize machine…
                </Button>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={previewMutation.isPending}
                    onClick={() => requestOwnership('local')}
                  >
                    Return to local configuration…
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={retrying}
                    onClick={() =>
                      void handleRetry(data.lastFailureCode === 'agent_ahead_of_server')
                    }
                  >
                    {data.lastFailureCode === 'agent_ahead_of_server'
                      ? 'Renew generation & resend'
                      : 'Retry delivery'}
                  </Button>
                </>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Desired configuration</CardTitle>
            <CardDescription>
              Deterministic inheritance: built-in defaults → global defaults → profile → machine
              overrides → local constraints. Arrays replace, omitted fields inherit.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {data.ownership === 'managed' ? (
              <>
                <div>
                  <div className="mb-1 text-xs font-medium text-muted-foreground">
                    Enabled collectors
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {data.resolvedConfig.enabledCollectors.length === 0 ? (
                      <span className="text-xs text-muted-foreground">None</span>
                    ) : (
                      data.resolvedConfig.enabledCollectors.map((id) => (
                        <Badge key={id} variant="secondary">
                          {catalog?.collectors.find((item) => item.id === id)?.displayName ?? id}
                        </Badge>
                      ))
                    )}
                  </div>
                </div>
                <div className="grid gap-1 sm:grid-cols-2">
                  {catalog?.intervalSettings.map((setting) => (
                    <div key={setting.key} className="flex justify-between gap-2 text-xs">
                      <span className="text-muted-foreground">{setting.displayName}</span>
                      <span className="font-mono">
                        {formatDurationMs(
                          (data.resolvedConfig.intervals as Record<string, number>)[setting.key],
                        )}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="text-xs text-muted-foreground">
                  Monitored services: {data.resolvedConfig.monitoredServices.join(', ') || 'none'} ·
                  Accounting interfaces:{' '}
                  {data.resolvedConfig.accountingInterfaces.join(', ') || 'none'}
                </div>
                <div className="text-xs text-muted-foreground">
                  Heartbeat grace: configured {data.availability.configuredUnreachableAfterSeconds}s
                  unreachable / {data.availability.configuredOfflineAfterSeconds}s offline;
                  effective {data.availability.effectiveUnreachableAfterSeconds}s /{' '}
                  {data.availability.effectiveOfflineAfterSeconds}s with{' '}
                  {formatDurationMs(data.availability.heartbeatIntervalMs)} heartbeat.
                </div>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">
                Centralized configuration is inactive. The agent applies its separate local
                configuration; centralized profiles and overrides are retained only when managed.
              </p>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Applied configuration</CardTitle>
            <CardDescription>
              Agent-reported state is read-only. Applied configuration comes from a truthful
              acknowledgment, not merely from a WebSocket send.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={data.deliveryStatus} />
              {data.appliedStatus && <Badge variant="outline">ack: {data.appliedStatus}</Badge>}
              {data.appliedReasonCode && (
                <span className="text-xs text-muted-foreground">
                  reason <code>{data.appliedReasonCode}</code>
                </span>
              )}
            </div>
            {data.appliedLimitations.length > 0 && (
              <div className="rounded border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
                <div className="font-medium">Local constraints applied</div>
                <ul className="mt-1 list-disc pl-4">
                  {data.appliedLimitations.map((item, index) => (
                    <li key={`${item.code}-${item.collector ?? item.field ?? index}`}>
                      <code>{item.code}</code>
                      {item.collector ? ` · ${item.collector}` : ''}
                      {item.field ? ` · ${item.field}` : ''}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div>
              <div className="mb-1 text-xs font-medium text-muted-foreground">
                Differences from desired
              </div>
              <ConfigChangeList changes={data.changesFromApplied} catalog={catalog} />
            </div>
          </CardContent>
        </Card>
      </div>

      {data.ownership === 'managed' && isAdmin && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Profile and machine overrides</CardTitle>
            <CardDescription>
              Changes are staged locally and reviewed with a server-side preview before applying.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap items-end gap-2">
              <div className="w-full max-w-xs">
                <Label className="text-xs">Assigned profile</Label>
                <Select value={profileDraft} onValueChange={handleProfileChange}>
                  <SelectTrigger size="sm" className="mt-1">
                    <SelectValue placeholder="Select profile" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__unchanged__">Keep current profile</SelectItem>
                    <SelectItem value="__none__">No profile (global defaults)</SelectItem>
                    {activeProfiles.map((profile) => (
                      <SelectItem key={profile.id} value={profile.id}>
                        {profile.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={previewMutation.isPending}
                onClick={() => {
                  if (!config) return
                  requestPreview({
                    kind: 'profile',
                    proposal: { profileId: config.profileId },
                  })
                }}
              >
                Preview current inheritance
              </Button>
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between">
                <div>
                  <div className="text-sm font-medium">Machine override fields</div>
                  <div className="text-xs text-muted-foreground">
                    Current overrides:{' '}
                    {Object.keys(overridesDisplay).length === 0
                      ? 'none'
                      : overrideFieldNames(overridesDisplay as MonitoringConfigPatch).join(', ')}
                  </div>
                </div>
              </div>
              {catalog && (
                <SettingsEditor
                  catalog={catalog}
                  baseline={data.overrides}
                  value={overrideDraft}
                  onChange={(next) => {
                    setOverrideDraft(next)
                    setOverrideDirty(true)
                  }}
                  origins={data.origins}
                />
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!overrideDirty || previewMutation.isPending}
                onClick={handlePreviewOverrides}
              >
                Preview override changes
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={!overrideDirty}
                onClick={() => {
                  setOverrideDraft({ settings: {}, resetFields: [] })
                  setOverrideDirty(false)
                }}
              >
                Discard override edits
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {data.ownership === 'managed' && !isAdmin && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Machine overrides</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Override fields:{' '}
            {Object.keys(overridesDisplay).length === 0
              ? 'none'
              : overrideFieldNames(data.overrides).join(', ')}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Agent-reported capabilities</CardTitle>
          <CardDescription>
            Collector availability, local restrictions and unsupported settings reported by the
            agent. This information is read-only.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <div className="text-xs text-muted-foreground">Reported supported collectors</div>
              <div className="mt-1 flex flex-wrap gap-1">
                {data.reported.supportedCollectors === null ? (
                  <span className="text-xs text-muted-foreground">Not reported yet</span>
                ) : data.reported.supportedCollectors.length === 0 ? (
                  <span className="text-xs text-muted-foreground">None</span>
                ) : (
                  data.reported.supportedCollectors.map((key) => (
                    <Badge key={key} variant="outline">
                      {key}
                    </Badge>
                  ))
                )}
              </div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Active collectors</div>
              <div className="mt-1 flex flex-wrap gap-1">
                {data.reported.activeCollectors === null ? (
                  <span className="text-xs text-muted-foreground">Not reported yet</span>
                ) : data.reported.activeCollectors.length === 0 ? (
                  <span className="text-xs text-muted-foreground">None</span>
                ) : (
                  data.reported.activeCollectors.map((key) => (
                    <Badge key={key} variant="secondary">
                      {key}
                    </Badge>
                  ))
                )}
              </div>
            </div>
          </div>
          {data.reported.collectors.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="text-left text-muted-foreground">
                  <tr>
                    <th className="py-1 pr-3">Collector</th>
                    <th className="py-1 pr-3">Available</th>
                    <th className="py-1 pr-3">Detail / error</th>
                  </tr>
                </thead>
                <tbody>
                  {data.reported.collectors.map((collector) => (
                    <tr key={collector.key} className="border-t">
                      <td className="py-1 pr-3 font-medium">{collector.key}</td>
                      <td className="py-1 pr-3">
                        <Badge variant={collector.available ? 'success' : 'warning'}>
                          {collector.available ? 'available' : 'unavailable'}
                        </Badge>
                      </td>
                      <td className="py-1 pr-3 text-muted-foreground">
                        {collector.lastError ?? collector.detail ?? '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data.reported.rejectedRevision !== null && (
            <div className="rounded border border-destructive/40 bg-destructive/10 p-2 text-xs">
              Revision {data.reported.rejectedRevision} was rejected with{' '}
              <code>{data.reported.rejectedReasonCode}</code> at{' '}
              {data.reported.rejectedAt
                ? formatTimestamp(data.reported.rejectedAt)
                : 'unknown time'}
              . The last working configuration remains applied on the agent.
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">Revision history</CardTitle>
              <CardDescription>
                Immutable configuration snapshots. Rollback creates a new revision and never
                modifies shared profiles.
              </CardDescription>
            </div>
            <Button size="sm" variant="outline" onClick={() => revisionsQuery.refetch()}>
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
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setDetailRevision(revision)}
                          >
                            Detail
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setCompareRevision(revision)}
                          >
                            Compare
                          </Button>
                          {isAdmin && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                requestPreview({ kind: 'rollback', revision: revision.revision })
                              }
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
          {historyHasMore && (
            <Button
              className="mt-2"
              size="sm"
              variant="outline"
              onClick={() => void loadMoreHistory()}
            >
              Load older revisions
            </Button>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={preview !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPreview(null)
            setPreviewAction(null)
          }
        }}
      >
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Review configuration change</DialogTitle>
            <DialogDescription>
              The preview is server-authoritative. Applying uses the preview fingerprint to reject
              stale reviews; your draft is preserved if a conflict occurs.
            </DialogDescription>
          </DialogHeader>
          {previewConfig && catalog && (
            <div className="space-y-3">
              <PreviewSummary
                summary={
                  preview?.preview
                    ? {
                        total: 1,
                        changed: previewConfig.changed ? 1 : 0,
                        unchanged: previewConfig.changed ? 0 : 1,
                        invalid: previewConfig.validationIssues.length > 0 ? 1 : 0,
                        offline: previewConfig.online ? 0 : 1,
                        unsupported: previewConfig.unsupported ? 1 : 0,
                        locallyRestricted: previewConfig.locallyRestricted ? 1 : 0,
                      }
                    : {
                        total: 0,
                        changed: 0,
                        unchanged: 0,
                        invalid: 0,
                        offline: 0,
                        unsupported: 0,
                        locallyRestricted: 0,
                      }
                }
              />
              <MachinePreviewCard preview={previewConfig} catalog={catalog} />
            </div>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setPreview(null)
                setPreviewAction(null)
              }}
            >
              Cancel
            </Button>
            <Button
              disabled={
                !isAdmin ||
                !preview ||
                !previewConfig ||
                previewConfig.validationIssues.length > 0 ||
                applyMutation.isPending
              }
              onClick={() => applyMutation.mutate()}
            >
              {applyMutation.isPending ? 'Applying…' : 'Confirm and apply'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={detailRevision !== null}
        onOpenChange={(open) => !open && setDetailRevision(null)}
      >
        <DialogContent className="max-h-[85vh] max-w-xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Revision {detailRevision?.revision}</DialogTitle>
            <DialogDescription>
              {detailRevision?.generation} · {detailRevision?.digest}
            </DialogDescription>
          </DialogHeader>
          {detailRevision && (
            <div className="space-y-2 text-xs">
              <div>
                Mode: <Badge variant="outline">{detailRevision.mode}</Badge> · source{' '}
                {detailRevision.source} · action {detailRevision.action}
              </div>
              <div>Previous revision: {detailRevision.previousRevision ?? '—'}</div>
              <div>Reason: {detailRevision.reason ?? '—'}</div>
              {detailRevision.effectiveConfig ? (
                <pre className="max-h-64 overflow-auto rounded bg-muted p-2 font-mono text-[11px]">
                  {JSON.stringify(detailRevision.effectiveConfig, null, 2)}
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

      <Dialog
        open={compareRevision !== null}
        onOpenChange={(open) => !open && setCompareRevision(null)}
      >
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              Compare revision {compareRevision?.revision} with current target
            </DialogTitle>
            <DialogDescription>
              Field-level differences between this snapshot and the current desired/applied
              configuration.
            </DialogDescription>
          </DialogHeader>
          {compareRevision && (
            <ConfigChangeList
              changes={diffConfigValues(
                compareRevision.effectiveConfig,
                data.appliedConfig ?? data.desiredConfig ?? null,
              )}
              catalog={catalog}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
