import type {
  AgentConfigurationCatalogDTO,
  AgentConfigurationDefaultsDTO,
  AgentConfigurationPreviewDTO,
  MonitoringConfigPatch,
} from '@monitoring/protocol'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { RefreshCwIcon, SaveIcon } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { ErrorState, LoadingState, PageHeader } from '@/components/page'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { api, queryKeys } from '@/lib/api'
import { useSessionQuery } from '@/lib/session'
import { SettingsTabs } from '@/pages/settings/settings-layout'
import { AgentConfigurationNav, ViewerNotice } from './nav'
import { PreviewMachineList, PreviewSummary } from './preview'
import { type SettingsDraft, SettingsEditor } from './settings-editor'
import { errorMessage, isConflict, normalizePreviewResponse } from './shared'

type UpdateResult = {
  defaults: AgentConfigurationDefaultsDTO
  preview: AgentConfigurationPreviewDTO
  results: Array<{
    machineId: string
    machineName: string
    status: string
    code?: string
    message?: string
    revision?: number
  }>
  summary: { total: number; changed: number; unchanged: number; errors: number }
}

export function GlobalDefaultsPage() {
  const queryClient = useQueryClient()
  const session = useSessionQuery()
  const isAdmin = session.data?.user.role === 'admin'
  const catalogQuery = useQuery({
    queryKey: queryKeys.agentConfiguration.catalog,
    queryFn: () => api.get<AgentConfigurationCatalogDTO>('/agent-configuration/catalog'),
  })
  const defaultsQuery = useQuery({
    queryKey: queryKeys.agentConfiguration.defaults,
    queryFn: () => api.get<AgentConfigurationDefaultsDTO>('/agent-configuration/defaults'),
  })
  const [draft, setDraft] = useState<SettingsDraft>({ settings: {}, resetFields: [] })
  const [preview, setPreview] = useState<{
    fingerprint: string
    machines: ReturnType<typeof normalizePreviewResponse>['machines']
    summary: AgentConfigurationPreviewDTO['summary']
  } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)

  const defaultsVersion = defaultsQuery.data?.version
  useEffect(() => {
    if (defaultsVersion === undefined) return
    setPreview(null)
    setConflict(false)
  }, [defaultsVersion])

  const dirty = Object.keys(draft.settings).length > 0 || draft.resetFields.length > 0

  const previewMutation = useMutation({
    mutationFn: async () => {
      const response = await api.post<unknown>('/agent-configuration/defaults/preview', {
        settings: draft.settings,
        resetFields: draft.resetFields,
      })
      return normalizePreviewResponse(response)
    },
    onSuccess: (result) => {
      setPreview(result)
      setError(null)
      setConflict(false)
    },
    onError: (err) => {
      setError(errorMessage(err))
      setConflict(isConflict(err))
    },
  })

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!preview) throw new Error('Preview the change before saving')
      const defaults = defaultsQuery.data
      if (!defaults) throw new Error('Defaults are still loading')
      return api.patch<UpdateResult>('/agent-configuration/defaults', {
        settings: draft.settings,
        resetFields: draft.resetFields,
        expectedVersion: defaults.version,
        previewFingerprint: preview.fingerprint,
        reason: 'Dashboard global defaults update',
      })
    },
    onSuccess: (result) => {
      toast.success(
        `Global defaults saved — ${result.summary.changed} machine(s) changed, ${result.summary.unchanged} unchanged${result.summary.errors ? `, ${result.summary.errors} with errors` : ''}. Delivery follows agent acknowledgments.`,
      )
      setDraft({ settings: {}, resetFields: [] })
      setPreview(null)
      setError(null)
      void queryClient.invalidateQueries({ queryKey: queryKeys.agentConfiguration.all })
    },
    onError: (err) => {
      setError(errorMessage(err))
      setConflict(isConflict(err))
    },
  })

  const proposedPatch: MonitoringConfigPatch = useMemo(() => draft.settings, [draft.settings])
  const changedCount = preview?.summary.changed ?? 0

  if (catalogQuery.isLoading || defaultsQuery.isLoading) return <LoadingState />
  if (catalogQuery.error)
    return <ErrorState error={catalogQuery.error} onRetry={() => catalogQuery.refetch()} />
  if (defaultsQuery.error)
    return <ErrorState error={defaultsQuery.error} onRetry={() => defaultsQuery.refetch()} />

  return (
    <div>
      <PageHeader
        title="Agent configuration"
        description="Set fleet-wide monitoring defaults, then layer profiles and per-machine overrides. Local installation files stay authoritative for identity, credentials and locally enforced restrictions."
      />
      <SettingsTabs active="agent-configuration" />
      <AgentConfigurationNav active="global" />
      <ViewerNotice isAdmin={isAdmin} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Badge variant="outline">Version {defaultsQuery.data?.version}</Badge>
        {dirty && <Badge variant="warning">Unsaved changes</Badge>}
        <div className="ml-auto flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!dirty || previewMutation.isPending || !isAdmin}
            onClick={() => {
              setDraft({ settings: {}, resetFields: [] })
              setPreview(null)
              setError(null)
            }}
          >
            Discard changes
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!dirty || previewMutation.isPending || !isAdmin}
            onClick={() => previewMutation.mutate()}
          >
            <RefreshCwIcon />{' '}
            {previewMutation.isPending ? 'Previewing…' : 'Preview affected machines'}
          </Button>
          <Button
            size="sm"
            disabled={!isAdmin || !dirty || !preview || saveMutation.isPending}
            onClick={() => saveMutation.mutate()}
          >
            <SaveIcon /> {saveMutation.isPending ? 'Saving…' : 'Save global defaults'}
          </Button>
        </div>
      </div>

      {error && (
        <div className="mb-4 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <div>{error}</div>
          {conflict && (
            <div className="mt-2 flex items-center gap-2">
              <span>
                Another administrator changed this configuration. Reload the latest version; your
                unsaved draft is preserved.
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  void defaultsQuery.refetch().then(() => {
                    setConflict(false)
                    setPreview(null)
                  })
                }}
              >
                Reload latest version
              </Button>
            </div>
          )}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Global defaults</CardTitle>
            <p className="text-xs text-muted-foreground">
              Changes here inherit to every centrally managed machine unless a profile or
              per-machine override takes precedence. Built-in defaults apply where no global value
              is set.
            </p>
          </CardHeader>
          <CardContent>
            {catalogQuery.data && (
              <SettingsEditor
                catalog={catalogQuery.data}
                baseline={defaultsQuery.data?.settings ?? {}}
                value={draft}
                onChange={(next) => {
                  setDraft(next)
                  setPreview(null)
                  setError(null)
                }}
                disabled={!isAdmin || saveMutation.isPending}
              />
            )}
            <div className="mt-3 text-[11px] text-muted-foreground">
              Proposed patch fields:{' '}
              {Object.keys(proposedPatch).length === 0 && draft.resetFields.length === 0
                ? 'none (no changes)'
                : `${Object.keys(proposedPatch).join(', ') || 'none'}${draft.resetFields.length ? ` · reset: ${draft.resetFields.join(', ')}` : ''}`}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Review before saving</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {!preview && (
              <p className="text-xs text-muted-foreground">
                No inputs publish changes automatically. Use “Preview affected machines” to review
                the fleet impact, then save intentionally. High-impact global updates require a
                fresh administrator session.
              </p>
            )}
            {preview && (
              <>
                <PreviewSummary summary={preview.summary} />
                <div className="text-xs text-muted-foreground">
                  {changedCount === 0
                    ? 'No managed machine effective configuration will change.'
                    : `${changedCount} machine(s) will receive a new revision after you save.`}
                </div>
                {changedCount > 0 && (
                  <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                    This is a fleet-wide change. Offline machines receive the latest snapshot on
                    reconnect; rejected snapshots stay visible until resolved.
                  </div>
                )}
                <PreviewMachineList machines={preview.machines} catalog={catalogQuery.data} />
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
