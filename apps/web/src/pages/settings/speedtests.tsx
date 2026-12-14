import type {
  AppSettingsDTO,
  SpeedtestServerDTO,
  SpeedtestServerInput,
  SpeedtestSettingsDTO,
} from '@monitoring/protocol'
import {
  SPEEDTEST_IP_VERSIONS,
  SPEEDTEST_PORT_STRATEGIES,
  SPEEDTEST_PROVIDER_TYPES,
  SPEEDTEST_SERVER_SELECTION_STRATEGIES,
  SPEEDTEST_TRANSPORTS,
} from '@monitoring/protocol'
import { formatBytes } from '@monitoring/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createRoute } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { ErrorState, LoadingState, PageHeader } from '@/components/page'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { RegistryCard } from '@/features/speedtests/settings/registry-card'
import {
  ConnectivityDialog,
  ResetDialog,
  ResultsDialog,
} from '@/features/speedtests/settings/registry-dialogs'
import { ServerDialog } from '@/features/speedtests/settings/server-dialog'
import {
  ByteField,
  Field,
  NullableByteField,
  NullableNumberField,
  NumberField,
  ToggleField,
} from '@/features/speedtests/settings-fields'
import { emptyServer, toServerInput, validateSettings } from '@/features/speedtests/settings-form'
import { api, type MachineListResponse, queryKeys } from '@/lib/api'
import { rootRoute } from '@/routes/root'
import { SettingsTabs } from './settings-layout'

export const speedtestSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/speedtests',
  component: SpeedtestSettingsPage,
})

function SpeedtestSettingsPage() {
  const queryClient = useQueryClient()
  const settingsQuery = useQuery({
    queryKey: queryKeys.settings,
    queryFn: () => api.get<AppSettingsDTO>('/settings'),
  })
  const serversQuery = useQuery({
    queryKey: queryKeys.speedtestServers,
    queryFn: () => api.get<SpeedtestServerDTO[]>('/speedtest/servers'),
  })
  const machinesQuery = useQuery({
    queryKey: queryKeys.machines,
    queryFn: () => api.get<MachineListResponse>('/machines'),
  })
  const [settings, setSettings] = useState<SpeedtestSettingsDTO | null>(null)
  const [serverForm, setServerForm] = useState<SpeedtestServerInput | null>(null)
  const [editingServerId, setEditingServerId] = useState<string | null>(null)
  const [resetOpen, setResetOpen] = useState(false)
  const [connectServer, setConnectServer] = useState<SpeedtestServerDTO | null>(null)
  const [resultsServer, setResultsServer] = useState<SpeedtestServerDTO | null>(null)

  useEffect(() => {
    if (settingsQuery.data) setSettings(settingsQuery.data.speedtest)
  }, [settingsQuery.data])

  const saveSettings = useMutation({
    mutationFn: (value: SpeedtestSettingsDTO) =>
      api.patch<SpeedtestSettingsDTO>('/settings/speedtest', value),
    onSuccess: (value) => {
      setSettings(value)
      toast.success('Speedtest settings saved')
      void queryClient.invalidateQueries({ queryKey: queryKeys.settings })
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Save failed'),
  })
  const saveServer = useMutation({
    mutationFn: (value: SpeedtestServerInput) =>
      editingServerId
        ? api.patch<SpeedtestServerDTO>(`/speedtest/servers/${value.id}`, value)
        : api.post<SpeedtestServerDTO>('/speedtest/servers', value),
    onSuccess: () => {
      setServerForm(null)
      setEditingServerId(null)
      toast.success('Server saved')
      void queryClient.invalidateQueries({ queryKey: queryKeys.speedtestServers })
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Save failed'),
  })
  const deleteServer = useMutation({
    mutationFn: (id: string) => api.delete(`/speedtest/servers/${id}`),
    onSuccess: () => {
      toast.success('Server deleted')
      void queryClient.invalidateQueries({ queryKey: queryKeys.speedtestServers })
      void queryClient.invalidateQueries({ queryKey: queryKeys.settings })
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Delete failed'),
  })
  const toggleServer = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      api.patch(`/speedtest/servers/${id}/enabled`, { enabled }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: queryKeys.speedtestServers }),
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Update failed'),
  })
  const duplicateServer = useMutation({
    mutationFn: (id: string) => api.post<SpeedtestServerDTO>(`/speedtest/servers/${id}/duplicate`),
    onSuccess: () => {
      toast.success('Server duplicated')
      void queryClient.invalidateQueries({ queryKey: queryKeys.speedtestServers })
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Duplicate failed'),
  })
  const reorder = useMutation({
    mutationFn: (ids: string[]) => api.patch('/speedtest/servers/reorder', { ids }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: queryKeys.speedtestServers }),
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Reorder failed'),
  })
  const restore = useMutation({
    mutationFn: () => api.post<{ inserted: number }>('/speedtest/servers/restore-builtins'),
    onSuccess: (result) => {
      toast.success(`${result.inserted} built-in server(s) restored`)
      void queryClient.invalidateQueries({ queryKey: queryKeys.speedtestServers })
      void queryClient.invalidateQueries({ queryKey: queryKeys.settings })
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Restore failed'),
  })
  const reset = useMutation({
    mutationFn: () =>
      api.post<{ servers: number }>('/speedtest/servers/reset', { confirm: 'RESET' }),
    onSuccess: (result) => {
      setResetOpen(false)
      toast.success(`Registry reset to ${result.servers} factory servers`)
      void queryClient.invalidateQueries({ queryKey: queryKeys.speedtestServers })
      void queryClient.invalidateQueries({ queryKey: queryKeys.settings })
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Reset failed'),
  })

  if (settingsQuery.isLoading || serversQuery.isLoading || machinesQuery.isLoading) {
    return <LoadingState />
  }
  if (settingsQuery.error) {
    return <ErrorState error={settingsQuery.error} onRetry={() => settingsQuery.refetch()} />
  }
  if (serversQuery.error) {
    return <ErrorState error={serversQuery.error} onRetry={() => serversQuery.refetch()} />
  }
  if (!settings) return null

  const servers = serversQuery.data ?? []
  const machines = machinesQuery.data?.machines ?? []
  const update = <K extends keyof SpeedtestSettingsDTO>(key: K, value: SpeedtestSettingsDTO[K]) =>
    setSettings((current) => (current ? { ...current, [key]: value } : current))
  const updateRetry = <K extends keyof SpeedtestSettingsDTO['retry']>(
    key: K,
    value: SpeedtestSettingsDTO['retry'][K],
  ) =>
    setSettings((current) =>
      current ? { ...current, retry: { ...current.retry, [key]: value } } : current,
    )

  const validation = validateSettings(settings, servers)

  return (
    <div>
      <PageHeader
        title="Speedtest settings"
        description="Centralized external iperf3 configuration, a persistent server registry and safety limits. Changes apply to newly requested tests without restarting the server or redeploying agents."
        actions={
          <Button
            size="sm"
            disabled={saveSettings.isPending || Boolean(validation)}
            onClick={() => saveSettings.mutate(settings)}
          >
            {saveSettings.isPending ? 'Saving…' : 'Save settings'}
          </Button>
        }
      />
      <SettingsTabs active="speedtest" />
      {validation ? (
        <p className="mb-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {validation}
        </p>
      ) : null}

      <div className="grid gap-3 xl:grid-cols-2">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">General configuration</CardTitle>
            <CardDescription>
              Provider is the test mechanism; transport is how iperf3 speaks. TCP is the default.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            <Field label="Default provider">
              <Select
                value={settings.provider}
                onValueChange={(value) =>
                  update('provider', value as SpeedtestSettingsDTO['provider'])
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SPEEDTEST_PROVIDER_TYPES.map((provider) => (
                    <SelectItem key={provider} value={provider}>
                      {provider === 'external-iperf3' ? 'External iPerf3' : 'Internal HTTP'}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Default transport">
              <Select
                value={settings.transport}
                onValueChange={(value) =>
                  update('transport', value as SpeedtestSettingsDTO['transport'])
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SPEEDTEST_TRANSPORTS.map((transport) => (
                    <SelectItem key={transport} value={transport}>
                      {transport.toUpperCase()}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Server selection">
              <Select
                value={settings.serverSelection}
                onValueChange={(value) =>
                  update('serverSelection', value as SpeedtestSettingsDTO['serverSelection'])
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SPEEDTEST_SERVER_SELECTION_STRATEGIES.map((strategy) => (
                    <SelectItem key={strategy} value={strategy}>
                      {strategy.replaceAll('-', ' ')}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Preferred server (manual)">
              <Select
                value={settings.preferredServerId ?? 'none'}
                onValueChange={(value) =>
                  update('preferredServerId', value === 'none' ? null : value)
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No fixed server</SelectItem>
                  {servers.map((server) => (
                    <SelectItem key={server.id} value={server.id}>
                      {server.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Preferred region">
              <Input
                value={settings.preferredRegion}
                onChange={(event) => update('preferredRegion', event.target.value)}
              />
            </Field>
            <Field label="Test direction">
              <Select
                value={settings.direction}
                onValueChange={(value) =>
                  update('direction', value as SpeedtestSettingsDTO['direction'])
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="both">Download and upload</SelectItem>
                  <SelectItem value="download">Download only</SelectItem>
                  <SelectItem value="upload">Upload only</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            <NumberField
              label="Download duration (s)"
              value={settings.downloadDurationSeconds}
              min={1}
              max={settings.maxDurationSeconds}
              onChange={(value) => update('downloadDurationSeconds', value)}
            />
            <NumberField
              label="Upload duration (s)"
              value={settings.uploadDurationSeconds}
              min={1}
              max={settings.maxDurationSeconds}
              onChange={(value) => update('uploadDurationSeconds', value)}
            />
            <NumberField
              label="Warm-up duration (s)"
              value={settings.warmupSeconds}
              min={0}
              max={60}
              onChange={(value) => update('warmupSeconds', value)}
            />
            <NumberField
              label="Parallel streams"
              value={settings.streams}
              min={1}
              max={settings.maxStreams}
              onChange={(value) => update('streams', value)}
            />
            <NumberField
              label="Reporting interval (ms)"
              value={settings.reportingIntervalMs}
              min={100}
              max={5000}
              step={100}
              onChange={(value) => update('reportingIntervalMs', value)}
            />
            <Field label="IP version">
              <Select
                value={settings.ipVersion}
                onValueChange={(value) =>
                  update('ipVersion', value as SpeedtestSettingsDTO['ipVersion'])
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SPEEDTEST_IP_VERSIONS.map((version) => (
                    <SelectItem key={version} value={version}>
                      {version === 'auto' ? 'Automatic' : `IPv${version}`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Network interface" hint="Blank means automatic.">
              <Input
                value={settings.interfaceName ?? ''}
                placeholder="auto"
                onChange={(event) => update('interfaceName', event.target.value || null)}
              />
            </Field>
            <NumberField
              label="Connection timeout (ms)"
              value={settings.connectionTimeoutMs}
              min={500}
              max={30000}
              step={100}
              onChange={(value) => update('connectionTimeoutMs', value)}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Server and port selection</CardTitle>
            <CardDescription>
              The backend sends the validated port list and this policy; the Go agent retries
              locally without new commands.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            <ToggleField
              label="Retry when the server is busy"
              checked={settings.retry.onBusy}
              onCheckedChange={(value) => updateRetry('onBusy', value)}
            />
            <ToggleField
              label="Retry on connection refused"
              checked={settings.retry.onRefused}
              onCheckedChange={(value) => updateRetry('onRefused', value)}
            />
            <ToggleField
              label="Retry on connection timeout"
              checked={settings.retry.onTimeout}
              onCheckedChange={(value) => updateRetry('onTimeout', value)}
            />
            <Field label="Default port strategy">
              <Select
                value={settings.retry.portStrategy}
                onValueChange={(value) =>
                  updateRetry(
                    'portStrategy',
                    value as SpeedtestSettingsDTO['retry']['portStrategy'],
                  )
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SPEEDTEST_PORT_STRATEGIES.map((strategy) => (
                    <SelectItem key={strategy} value={strategy}>
                      {strategy.replaceAll('-', ' ')}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <NumberField
              label="Maximum port attempts per server"
              value={settings.retry.maxPortAttempts}
              min={1}
              max={50}
              onChange={(value) => updateRetry('maxPortAttempts', value)}
            />
            <NumberField
              label="Minimum retry delay (ms)"
              value={settings.retry.minRetryDelayMs}
              min={0}
              max={10000}
              step={50}
              onChange={(value) => updateRetry('minRetryDelayMs', value)}
            />
            <NumberField
              label="Maximum retry delay (ms)"
              value={settings.retry.maxRetryDelayMs}
              min={0}
              max={10000}
              step={50}
              onChange={(value) => updateRetry('maxRetryDelayMs', value)}
            />
            <ToggleField
              label="Automatic server fallback"
              checked={settings.serverFallbackEnabled}
              onCheckedChange={(value) => update('serverFallbackEnabled', value)}
            />
            <ToggleField
              label="Manual server can fall back to another"
              checked={settings.manualServerFallback}
              onCheckedChange={(value) => update('manualServerFallback', value)}
            />
            <NumberField
              label="Maximum servers attempted"
              value={settings.maxServersAttempted}
              min={1}
              max={20}
              onChange={(value) => update('maxServersAttempted', value)}
            />
            <NumberField
              label="Target selection deadline (ms)"
              value={settings.selectionDeadlineMs}
              min={1000}
              max={180000}
              step={1000}
              onChange={(value) => update('selectionDeadlineMs', value)}
            />
            <p className="sm:col-span-2 text-[11px] text-muted-foreground">
              A successful TCP connection does not prove iperf3 is available: retries happen only
              after a connection or negotiation failure, before traffic starts. Once traffic has
              flowed the test is not repeated automatically.
            </p>
          </CardContent>
        </Card>
      </div>

      <Card className="mt-3">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Resource limits and safety</CardTitle>
          <CardDescription>
            Limits always take precedence over per-test or per-machine values. Estimated traffic
            includes both directions and warm-up.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <NumberField
            label="Maximum duration (s)"
            value={settings.maxDurationSeconds}
            min={1}
            max={60}
            onChange={(value) => update('maxDurationSeconds', value)}
          />
          <NumberField
            label="Maximum streams"
            value={settings.maxStreams}
            min={1}
            max={256}
            onChange={(value) => update('maxStreams', value)}
          />
          <NullableNumberField
            label="Maximum aggregate bitrate (Mbps)"
            value={settings.maxAggregateBitrateMbps}
            min={1}
            max={1_000_000}
            onChange={(value) => update('maxAggregateBitrateMbps', value)}
          />
          <ByteField
            label="Maximum estimated traffic/test"
            value={settings.maxEstimatedTrafficBytes}
            onChange={(value) => update('maxEstimatedTrafficBytes', value)}
          />
          <NullableByteField
            label="Daily traffic budget"
            value={settings.dailyTrafficBudgetBytes}
            onChange={(value) => update('dailyTrafficBudgetBytes', value)}
          />
          <NumberField
            label="Maximum concurrent tests"
            value={settings.maxConcurrentTests}
            min={1}
            max={50}
            onChange={(value) => update('maxConcurrentTests', value)}
          />
          <NumberField
            label="Minimum cooldown (s)"
            value={settings.minCooldownSeconds}
            min={0}
            max={86400}
            onChange={(value) => update('minCooldownSeconds', value)}
          />
          <ByteField
            label="High-bandwidth confirmation threshold"
            value={settings.highBandwidthThresholdBytes}
            onChange={(value) => update('highBandwidthThresholdBytes', value)}
          />
          <NumberField
            label="Maximum expanded ports"
            value={settings.maxExpandedPorts}
            min={1}
            max={1024}
            onChange={(value) => update('maxExpandedPorts', value)}
          />
          <ToggleField
            label="Allow custom targets"
            checked={settings.allowCustomTargets}
            onCheckedChange={(value) => update('allowCustomTargets', value)}
          />
          <ToggleField
            label="Allow trusted private targets"
            checked={settings.allowPrivateTargets}
            onCheckedChange={(value) => update('allowPrivateTargets', value)}
          />
          <Field label="Trusted private CIDRs" hint="One per line or comma separated.">
            <Textarea
              className="min-h-16 text-xs"
              value={settings.trustedPrivateCidrs.join('\n')}
              onChange={(event) =>
                update(
                  'trustedPrivateCidrs',
                  event.target.value
                    .split(/[\s,]+/)
                    .map((value) => value.trim())
                    .filter(Boolean),
                )
              }
            />
          </Field>
          <p className="sm:col-span-2 lg:col-span-3 text-[11px] text-muted-foreground">
            Example: 40 Gbps for 10 s in each direction is about {formatBytes(100 * 1024 ** 3)} of
            payload before overhead. No recurring high-bandwidth schedule is created automatically.
          </p>
        </CardContent>
      </Card>

      <RegistryCard
        servers={servers}
        onAdd={() => {
          setEditingServerId(null)
          setServerForm(emptyServer(servers))
        }}
        onEdit={(server) => {
          setEditingServerId(server.id)
          setServerForm(toServerInput(server))
        }}
        onDelete={(server) => {
          if (confirm(`Delete ${server.name}? Existing history keeps its snapshot.`)) {
            deleteServer.mutate(server.id)
          }
        }}
        onDuplicate={(server) => duplicateServer.mutate(server.id)}
        onToggle={(server) => toggleServer.mutate({ id: server.id, enabled: !server.enabled })}
        onReorder={(ids) => reorder.mutate(ids)}
        onRestore={() => restore.mutate()}
        onReset={() => setResetOpen(true)}
        onConnect={setConnectServer}
        onResults={setResultsServer}
      />

      <ServerDialog
        value={serverForm}
        editing={Boolean(editingServerId)}
        maxExpandedPorts={settings.maxExpandedPorts}
        pending={saveServer.isPending}
        onChange={setServerForm}
        onClose={() => setServerForm(null)}
        onSave={(value) => saveServer.mutate(value)}
      />
      <ResetDialog
        open={resetOpen}
        pending={reset.isPending}
        onOpenChange={setResetOpen}
        onConfirm={() => reset.mutate()}
      />
      <ConnectivityDialog
        server={connectServer}
        machines={machines}
        onOpenChange={(open) => {
          if (!open) setConnectServer(null)
        }}
      />
      <ResultsDialog
        server={resultsServer}
        onOpenChange={(open) => {
          if (!open) setResultsServer(null)
        }}
      />
    </div>
  )
}
