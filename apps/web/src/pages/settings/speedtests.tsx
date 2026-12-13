import type {
  AppSettingsDTO,
  MachineSummary,
  SpeedtestDTO,
  SpeedtestServerDTO,
  SpeedtestServerInput,
  SpeedtestSettingsDTO,
} from '@monitoring/protocol'
import {
  formatSpeedtestCapacity,
  parsePortExpression,
  SPEEDTEST_IP_VERSIONS,
  SPEEDTEST_PORT_STRATEGIES,
  SPEEDTEST_PROVIDER_TYPES,
  SPEEDTEST_SERVER_CLASSIFICATIONS,
  SPEEDTEST_SERVER_IP_VERSIONS,
  SPEEDTEST_SERVER_SELECTION_STRATEGIES,
  SPEEDTEST_TRANSPORTS,
  speedtestServerLocation,
} from '@monitoring/protocol'
import { formatBytes, formatRelativeTime } from '@monitoring/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createRoute } from '@tanstack/react-router'
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CopyIcon,
  GripVerticalIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ServerIcon,
  Trash2Icon,
  WifiIcon,
} from 'lucide-react'
import { type DragEvent, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { ErrorState, LoadingState, PageHeader } from '@/components/page'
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { api, type MachineListResponse, queryKeys } from '@/lib/api'
import { rootRoute } from '@/routes/root'
import { SettingsTabs } from './settings-layout'

export const speedtestSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/speedtests',
  component: SpeedtestSettingsPage,
})

interface SpeedtestProbeResult {
  id: string
  machineId: string
  status: string
  result: Record<string, unknown> | null
  error: string | null
  createdAt: number
  completedAt: number | null
}

function SpeedtestSettingsPage() {
  const queryClient = useQueryClient()
  const settingsQuery = useQuery({
    queryKey: queryKeys.settings,
    queryFn: () => api.get<AppSettingsDTO>('/settings'),
  })
  const serversQuery = useQuery({
    queryKey: ['speedtest-servers'],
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
      void queryClient.invalidateQueries({ queryKey: ['speedtest-servers'] })
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Save failed'),
  })
  const deleteServer = useMutation({
    mutationFn: (id: string) => api.delete(`/speedtest/servers/${id}`),
    onSuccess: () => {
      toast.success('Server deleted')
      void queryClient.invalidateQueries({ queryKey: ['speedtest-servers'] })
      void queryClient.invalidateQueries({ queryKey: queryKeys.settings })
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Delete failed'),
  })
  const toggleServer = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      api.patch(`/speedtest/servers/${id}/enabled`, { enabled }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['speedtest-servers'] }),
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Update failed'),
  })
  const duplicateServer = useMutation({
    mutationFn: (id: string) => api.post<SpeedtestServerDTO>(`/speedtest/servers/${id}/duplicate`),
    onSuccess: () => {
      toast.success('Server duplicated')
      void queryClient.invalidateQueries({ queryKey: ['speedtest-servers'] })
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Duplicate failed'),
  })
  const reorder = useMutation({
    mutationFn: (ids: string[]) => api.patch('/speedtest/servers/reorder', { ids }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['speedtest-servers'] }),
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Reorder failed'),
  })
  const restore = useMutation({
    mutationFn: () => api.post<{ inserted: number }>('/speedtest/servers/restore-builtins'),
    onSuccess: (result) => {
      toast.success(`${result.inserted} built-in server(s) restored`)
      void queryClient.invalidateQueries({ queryKey: ['speedtest-servers'] })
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
      void queryClient.invalidateQueries({ queryKey: ['speedtest-servers'] })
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

function Field({
  label,
  hint,
  children,
}: {
  label: string
  hint?: string
  children: React.ReactNode
}) {
  return (
    <div className="space-y-1">
      <Label className="text-[11px]">{label}</Label>
      {children}
      {hint ? <p className="text-[10px] text-muted-foreground">{hint}</p> : null}
    </div>
  )
}

function NumberField({
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  onChange: (value: number) => void
}) {
  return (
    <Field label={label}>
      <Input
        type="number"
        className="h-8 text-xs"
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </Field>
  )
}

function NullableNumberField({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string
  value: number | null
  min: number
  max: number
  onChange: (value: number | null) => void
}) {
  return (
    <Field label={label} hint="Blank means not enforced.">
      <Input
        type="number"
        className="h-8 text-xs"
        value={value ?? ''}
        min={min}
        max={max}
        onChange={(event) =>
          onChange(event.target.value === '' ? null : Number(event.target.value))
        }
      />
    </Field>
  )
}

function ByteField({
  label,
  value,
  onChange,
}: {
  label: string
  value: number
  onChange: (value: number) => void
}) {
  return (
    <Field label={label} hint="Expressed in GiB.">
      <Input
        type="number"
        className="h-8 text-xs"
        min={0}
        step={0.5}
        value={Number((value / 1024 ** 3).toFixed(2))}
        onChange={(event) => onChange(Math.round(Number(event.target.value) * 1024 ** 3))}
      />
    </Field>
  )
}

function NullableByteField({
  label,
  value,
  onChange,
}: {
  label: string
  value: number | null
  onChange: (value: number | null) => void
}) {
  return (
    <Field label={label} hint="Expressed in GiB; blank disables the budget.">
      <Input
        type="number"
        className="h-8 text-xs"
        min={0}
        step={0.5}
        value={value === null ? '' : Number((value / 1024 ** 3).toFixed(2))}
        onChange={(event) =>
          onChange(
            event.target.value === '' ? null : Math.round(Number(event.target.value) * 1024 ** 3),
          )
        }
      />
    </Field>
  )
}

function ToggleField({
  label,
  checked,
  onCheckedChange,
}: {
  label: string
  checked: boolean
  onCheckedChange: (value: boolean) => void
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border border-border/60 px-3 py-2">
      <span className="text-[11px]">{label}</span>
      <Switch checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  )
}

function validateSettings(
  settings: SpeedtestSettingsDTO,
  servers: SpeedtestServerDTO[],
): string | null {
  if (
    settings.transport === 'udp' &&
    (settings.maxAggregateBitrateMbps === null || settings.maxAggregateBitrateMbps <= 0)
  ) {
    return 'UDP requires an explicit maximum aggregate bitrate.'
  }
  if (
    settings.provider === 'external-iperf3' &&
    settings.serverSelection === 'manual' &&
    !settings.preferredServerId
  ) {
    return 'Manual server selection requires a preferred server.'
  }
  if (
    settings.preferredServerId &&
    !servers.some((server) => server.id === settings.preferredServerId)
  ) {
    return 'The preferred server no longer exists; choose another or use automatic selection.'
  }
  if (settings.downloadDurationSeconds > settings.maxDurationSeconds) {
    return 'Download duration cannot exceed the maximum duration.'
  }
  if (settings.uploadDurationSeconds > settings.maxDurationSeconds) {
    return 'Upload duration cannot exceed the maximum duration.'
  }
  if (settings.streams > settings.maxStreams) {
    return 'Streams cannot exceed the maximum streams limit.'
  }
  if (settings.retry.maxRetryDelayMs < settings.retry.minRetryDelayMs) {
    return 'The maximum retry delay must be greater than or equal to the minimum.'
  }
  if (settings.highBandwidthThresholdBytes > settings.maxEstimatedTrafficBytes) {
    return 'The confirmation threshold cannot exceed the maximum estimated traffic.'
  }
  return null
}

function toServerInput(server: SpeedtestServerDTO): SpeedtestServerInput {
  return {
    id: server.id,
    name: server.name,
    provider: server.provider,
    host: server.host,
    portExpression: server.portExpression,
    transports: server.transports,
    country: server.country,
    city: server.city,
    region: server.region,
    capacityMbps: server.capacityMbps,
    ipVersions: server.ipVersions,
    directions: server.directions,
    maxDurationSeconds: server.maxDurationSeconds,
    maxStreams: server.maxStreams,
    maxBitrateMbps: server.maxBitrateMbps,
    priority: server.priority,
    enabled: server.enabled,
    classification: server.classification,
    documentationUrl: server.documentationUrl,
    notes: server.notes,
  }
}

function emptyServer(servers: SpeedtestServerDTO[]): SpeedtestServerInput {
  const maxPriority = servers.reduce((maximum, server) => Math.max(maximum, server.priority), 0)
  return {
    id: '',
    name: '',
    provider: 'external-iperf3',
    host: '',
    portExpression: '5200-5209',
    transports: ['tcp'],
    country: 'FR',
    city: null,
    region: null,
    capacityMbps: null,
    ipVersions: ['4'],
    directions: ['download', 'upload'],
    maxDurationSeconds: null,
    maxStreams: null,
    maxBitrateMbps: null,
    priority: maxPriority + 10,
    enabled: true,
    classification: 'public',
    documentationUrl: null,
    notes: null,
  }
}

function RegistryCard({
  servers,
  onAdd,
  onEdit,
  onDelete,
  onDuplicate,
  onToggle,
  onReorder,
  onRestore,
  onReset,
  onConnect,
  onResults,
}: {
  servers: SpeedtestServerDTO[]
  onAdd: () => void
  onEdit: (server: SpeedtestServerDTO) => void
  onDelete: (server: SpeedtestServerDTO) => void
  onDuplicate: (server: SpeedtestServerDTO) => void
  onToggle: (server: SpeedtestServerDTO) => void
  onReorder: (ids: string[]) => void
  onRestore: () => void
  onReset: () => void
  onConnect: (server: SpeedtestServerDTO) => void
  onResults: (server: SpeedtestServerDTO) => void
}) {
  const [country, setCountry] = useState('all')
  const [transport, setTransport] = useState('all')
  const [minBandwidth, setMinBandwidth] = useState('')
  const [enabled, setEnabled] = useState('all')
  const [dragged, setDragged] = useState<string | null>(null)

  const countries = useMemo(
    () => [...new Set(servers.map((server) => server.country))].sort(),
    [servers],
  )
  const filtered = servers.filter((server) => {
    if (country !== 'all' && server.country !== country) return false
    if (transport !== 'all' && !server.transports.includes(transport as 'tcp' | 'udp')) return false
    if (minBandwidth && (server.capacityMbps ?? 0) < Number(minBandwidth) * 1000) return false
    if (enabled !== 'all' && server.enabled !== (enabled === 'enabled')) return false
    return true
  })

  function drop(event: DragEvent<HTMLTableRowElement>, targetId: string) {
    event.preventDefault()
    if (!dragged || dragged === targetId) return
    const ids = servers.map((server) => server.id)
    const from = ids.indexOf(dragged)
    const to = ids.indexOf(targetId)
    if (from < 0 || to < 0) return
    ids.splice(from, 1)
    ids.splice(to, 0, dragged)
    setDragged(null)
    onReorder(ids)
  }

  function move(id: string, direction: -1 | 1) {
    const ids = servers.map((server) => server.id)
    const index = ids.indexOf(id)
    const target = index + direction
    if (index < 0 || target < 0 || target >= ids.length) return
    ids.splice(index, 1)
    ids.splice(target, 0, id)
    onReorder(ids)
  }

  return (
    <Card className="mt-3">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-2 pb-2">
        <div>
          <CardTitle className="flex items-center gap-1.5 text-sm">
            <ServerIcon className="size-4" /> External server registry
          </CardTitle>
          <CardDescription>
            Admin-managed iperf3 servers. Priority and drag/drop order drive automatic selection;
            advertised capacity is informational only.
          </CardDescription>
        </div>
        <div className="flex flex-wrap gap-1">
          <Button size="sm" variant="outline" onClick={onRestore}>
            <RotateCcwIcon /> Restore built-ins
          </Button>
          <Button size="sm" variant="outline" onClick={onReset}>
            <RefreshCwIcon /> Reset registry
          </Button>
          <Button size="sm" onClick={onAdd}>
            <PlusIcon /> Add server
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-2 p-3 pt-0">
        <div className="flex flex-wrap gap-2">
          <Select value={country} onValueChange={setCountry}>
            <SelectTrigger size="sm">
              <SelectValue placeholder="Country" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All countries</SelectItem>
              {countries.map((value) => (
                <SelectItem key={value} value={value}>
                  {value}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={transport} onValueChange={setTransport}>
            <SelectTrigger size="sm">
              <SelectValue placeholder="Protocol" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All protocols</SelectItem>
              <SelectItem value="tcp">TCP</SelectItem>
              <SelectItem value="udp">UDP</SelectItem>
            </SelectContent>
          </Select>
          <Select value={enabled} onValueChange={setEnabled}>
            <SelectTrigger size="sm">
              <SelectValue placeholder="Status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              <SelectItem value="enabled">Enabled</SelectItem>
              <SelectItem value="disabled">Disabled</SelectItem>
            </SelectContent>
          </Select>
          <Input
            className="h-8 w-40 text-xs"
            placeholder="Min Gbps"
            type="number"
            min={0}
            value={minBandwidth}
            onChange={(event) => setMinBandwidth(event.target.value)}
          />
        </div>
        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-8" />
                <TableHead>#</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Hostname</TableHead>
                <TableHead>Ports</TableHead>
                <TableHead>Provider</TableHead>
                <TableHead>Location</TableHead>
                <TableHead>Advertised</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Enabled</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((server) => (
                <TableRow
                  key={server.id}
                  draggable
                  onDragStart={() => setDragged(server.id)}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => drop(event, server.id)}
                >
                  <TableCell className="cursor-grab text-muted-foreground">
                    <GripVerticalIcon className="size-3.5" />
                  </TableCell>
                  <TableCell className="tabular">{server.priority}</TableCell>
                  <TableCell>
                    <div className="font-medium">{server.name}</div>
                    <div className="text-[10px] text-muted-foreground">
                      {server.classification} {server.builtin ? '· built-in' : ''}
                    </div>
                  </TableCell>
                  <TableCell className="font-mono text-[10px]">{server.host}</TableCell>
                  <TableCell
                    className="max-w-36 truncate font-mono text-[10px]"
                    title={server.portExpression}
                  >
                    {server.portExpression}
                    <span className="ml-1 text-muted-foreground">({server.ports.length})</span>
                  </TableCell>
                  <TableCell>
                    <div className="text-[9px] text-muted-foreground">{server.provider}</div>
                    <div className="flex gap-1">
                      {server.transports.map((value) => (
                        <Badge key={value} variant="outline">
                          {value.toUpperCase()}
                        </Badge>
                      ))}
                    </div>
                  </TableCell>
                  <TableCell className="text-[10px]">{speedtestServerLocation(server)}</TableCell>
                  <TableCell className="tabular text-[10px]">
                    {formatSpeedtestCapacity(server.capacityMbps)}
                  </TableCell>
                  <TableCell>
                    <Badge variant={server.enabled ? 'success' : 'outline'}>
                      {server.enabled ? 'enabled' : 'disabled'}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Switch checked={server.enabled} onCheckedChange={() => onToggle(server)} />
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-0.5">
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title="Move up"
                        onClick={() => move(server.id, -1)}
                      >
                        <ArrowUpIcon />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title="Move down"
                        onClick={() => move(server.id, 1)}
                      >
                        <ArrowDownIcon />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title="Test connectivity"
                        onClick={() => onConnect(server)}
                      >
                        <WifiIcon />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title="Recent results"
                        onClick={() => onResults(server)}
                      >
                        <RefreshCwIcon />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title="Duplicate"
                        onClick={() => onDuplicate(server)}
                      >
                        <CopyIcon />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title="Edit"
                        onClick={() => onEdit(server)}
                      >
                        <PencilIcon />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title="Delete"
                        onClick={() => onDelete(server)}
                      >
                        <Trash2Icon />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {!filtered.length ? (
            <p className="p-3 text-xs text-muted-foreground">No server matches these filters.</p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  )
}

function ServerDialog({
  value,
  editing,
  maxExpandedPorts,
  pending,
  onChange,
  onClose,
  onSave,
}: {
  value: SpeedtestServerInput | null
  editing: boolean
  maxExpandedPorts: number
  pending: boolean
  onChange: (value: SpeedtestServerInput | null) => void
  onClose: () => void
  onSave: (value: SpeedtestServerInput) => void
}) {
  if (!value) return null
  const parsed = parsePortExpression(value.portExpression, maxExpandedPorts)
  const valid =
    value.id.trim().length > 0 &&
    value.name.trim().length > 0 &&
    value.host.trim().length > 0 &&
    parsed.valid &&
    value.transports.length > 0 &&
    (!value.transports.includes('udp') || Boolean(value.maxBitrateMbps)) &&
    value.ipVersions.length > 0 &&
    value.directions.length > 0
  const update = <K extends keyof SpeedtestServerInput>(key: K, next: SpeedtestServerInput[K]) =>
    onChange({ ...value, [key]: next })

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editing ? 'Edit server' : 'Add server'}</DialogTitle>
          <DialogDescription>
            Only external iperf3 servers are registered. Unknown capabilities must stay blank rather
            than being assumed unlimited.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Stable id">
            <Input
              data-testid="server-form-id"
              value={value.id}
              disabled={editing}
              placeholder="my-server"
              onChange={(event) => update('id', event.target.value)}
            />
          </Field>
          <Field label="Display name">
            <Input
              data-testid="server-form-name"
              value={value.name}
              onChange={(event) => update('name', event.target.value)}
            />
          </Field>
          <Field label="Hostname / IP">
            <Input
              data-testid="server-form-host"
              value={value.host}
              onChange={(event) => update('host', event.target.value)}
            />
          </Field>
          <Field
            label="Port expression"
            hint={parsed.valid ? `${parsed.count} valid ports` : (parsed.error ?? undefined)}
          >
            <Input
              data-testid="server-form-ports"
              value={value.portExpression}
              onChange={(event) => update('portExpression', event.target.value)}
            />
          </Field>
          <div className="space-y-1">
            <Label className="text-[11px]">Transports</Label>
            <div className="flex gap-2">
              {SPEEDTEST_TRANSPORTS.map((transport) => (
                <label
                  key={transport}
                  className="flex items-center gap-1 rounded border px-2 py-1 text-xs"
                >
                  <input
                    type="checkbox"
                    checked={value.transports.includes(transport)}
                    onChange={(event) =>
                      update(
                        'transports',
                        event.target.checked
                          ? [...value.transports, transport]
                          : value.transports.filter((entry) => entry !== transport),
                      )
                    }
                  />
                  {transport.toUpperCase()}
                </label>
              ))}
            </div>
          </div>
          <div className="space-y-1">
            <Label className="text-[11px]">IP versions</Label>
            <div className="flex gap-2">
              {SPEEDTEST_SERVER_IP_VERSIONS.map((version) => (
                <label
                  key={version}
                  className="flex items-center gap-1 rounded border px-2 py-1 text-xs"
                >
                  <input
                    type="checkbox"
                    checked={value.ipVersions.includes(version)}
                    onChange={(event) =>
                      update(
                        'ipVersions',
                        event.target.checked
                          ? [...value.ipVersions, version]
                          : value.ipVersions.filter((entry) => entry !== version),
                      )
                    }
                  />
                  IPv{version}
                </label>
              ))}
            </div>
          </div>
          <div className="space-y-1">
            <Label className="text-[11px]">Directions</Label>
            <div className="flex gap-2">
              {(['download', 'upload'] as const).map((direction) => (
                <label
                  key={direction}
                  className="flex items-center gap-1 rounded border px-2 py-1 text-xs"
                >
                  <input
                    type="checkbox"
                    checked={value.directions.includes(direction)}
                    onChange={(event) =>
                      update(
                        'directions',
                        event.target.checked
                          ? [...value.directions, direction]
                          : value.directions.filter((entry) => entry !== direction),
                      )
                    }
                  />
                  {direction}
                </label>
              ))}
            </div>
          </div>
          <Field label="Country code">
            <Input
              value={value.country}
              maxLength={2}
              onChange={(event) => update('country', event.target.value.toUpperCase())}
            />
          </Field>
          <Field label="City">
            <Input
              value={value.city ?? ''}
              onChange={(event) => update('city', event.target.value || null)}
            />
          </Field>
          <Field label="Region">
            <Input
              value={value.region ?? ''}
              onChange={(event) => update('region', event.target.value || null)}
            />
          </Field>
          <Field label="Advertised capacity (Mbps)" hint="Blank means unknown, not unlimited.">
            <Input
              type="number"
              value={value.capacityMbps ?? ''}
              onChange={(event) =>
                update(
                  'capacityMbps',
                  event.target.value === '' ? null : Number(event.target.value),
                )
              }
            />
          </Field>
          <Field label="Max duration (s)" hint="Blank means unknown; global limits still apply.">
            <Input
              type="number"
              value={value.maxDurationSeconds ?? ''}
              onChange={(event) =>
                update(
                  'maxDurationSeconds',
                  event.target.value === '' ? null : Number(event.target.value),
                )
              }
            />
          </Field>
          <Field label="Max streams" hint="Blank means unknown; global limits still apply.">
            <Input
              type="number"
              value={value.maxStreams ?? ''}
              onChange={(event) =>
                update('maxStreams', event.target.value === '' ? null : Number(event.target.value))
              }
            />
          </Field>
          <Field label="Max bitrate (Mbps)" hint="Required for UDP servers.">
            <Input
              type="number"
              value={value.maxBitrateMbps ?? ''}
              onChange={(event) =>
                update(
                  'maxBitrateMbps',
                  event.target.value === '' ? null : Number(event.target.value),
                )
              }
            />
          </Field>
          <Field label="Priority">
            <Input
              type="number"
              value={value.priority}
              onChange={(event) => update('priority', Number(event.target.value))}
            />
          </Field>
          <Field label="Classification">
            <Select
              value={value.classification}
              onValueChange={(next) =>
                update('classification', next as SpeedtestServerInput['classification'])
              }
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SPEEDTEST_SERVER_CLASSIFICATIONS.map((classification) => (
                  <SelectItem key={classification} value={classification}>
                    {classification}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Documentation URL">
            <Input
              value={value.documentationUrl ?? ''}
              onChange={(event) => update('documentationUrl', event.target.value || null)}
            />
          </Field>
          <div className="space-y-1 sm:col-span-2">
            <Label className="text-[11px]">Notes</Label>
            <Textarea
              className="min-h-16 text-xs"
              value={value.notes ?? ''}
              onChange={(event) => update('notes', event.target.value || null)}
            />
          </div>
          <div className="flex items-center justify-between rounded-md border px-3 py-2 sm:col-span-2">
            <span className="text-xs">Enabled</span>
            <Switch
              checked={value.enabled}
              onCheckedChange={(checked) => update('enabled', checked)}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="sm"
            data-testid="server-form-save"
            disabled={!valid || pending}
            onClick={() => onSave(value)}
          >
            {pending ? 'Saving…' : 'Save server'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ResetDialog({
  open,
  pending,
  onOpenChange,
  onConfirm,
}: {
  open: boolean
  pending: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
}) {
  const [confirmation, setConfirmation] = useState('')
  useEffect(() => {
    if (open) setConfirmation('')
  }, [open])
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Reset the server registry?</DialogTitle>
          <DialogDescription>
            This deletes every custom server and restores the factory list. Existing speedtest
            history keeps its configuration snapshot. Type RESET to continue.
          </DialogDescription>
        </DialogHeader>
        <Input value={confirmation} onChange={(event) => setConfirmation(event.target.value)} />
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="destructive"
            disabled={confirmation !== 'RESET' || pending}
            onClick={onConfirm}
          >
            {pending ? 'Resetting…' : 'Reset registry'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ConnectivityDialog({
  server,
  machines,
  onOpenChange,
}: {
  server: SpeedtestServerDTO | null
  machines: MachineSummary[]
  onOpenChange: (open: boolean) => void
}) {
  const queryClient = useQueryClient()
  const [machineId, setMachineId] = useState(machines[0]?.id ?? '')
  const probes = useQuery({
    queryKey: ['speedtest-probes', server?.id],
    queryFn: () => api.get<SpeedtestProbeResult[]>(`/speedtest/servers/${server?.id}/probes`),
    enabled: Boolean(server),
    refetchInterval: 3000,
  })
  const probe = useMutation({
    mutationFn: () => api.post(`/speedtest/servers/${server?.id}/probe`, { machineId }),
    onSuccess: () => {
      toast.success('Connectivity test queued')
      void queryClient.invalidateQueries({ queryKey: ['speedtest-probes', server?.id] })
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Probe failed'),
  })
  if (!server) return null
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Test {server.name} connectivity</DialogTitle>
          <DialogDescription>
            TCP reachability from an agent. iperf3 availability still requires an actual
            negotiation, so a connected port is not a guarantee.
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Select value={machineId} onValueChange={setMachineId}>
            <SelectTrigger className="w-full">
              <SelectValue placeholder="Select an agent" />
            </SelectTrigger>
            <SelectContent>
              {machines.map((machine) => (
                <SelectItem
                  key={machine.id}
                  value={machine.id}
                  disabled={machine.status !== 'online'}
                >
                  {machine.displayName} · {machine.status}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button size="sm" disabled={!machineId || probe.isPending} onClick={() => probe.mutate()}>
            Test
          </Button>
        </div>
        <div className="max-h-64 space-y-2 overflow-y-auto">
          {probes.data?.length ? (
            probes.data.map((entry) => (
              <div key={entry.id} className="rounded-md border p-2 text-[11px]">
                <div className="flex justify-between">
                  <span className="font-medium">{formatRelativeTime(entry.createdAt)}</span>
                  <Badge variant={entry.status === 'completed' ? 'success' : 'warning'}>
                    {entry.status}
                  </Badge>
                </div>
                {Array.isArray(entry.result?.results) ? (
                  <div className="mt-1 space-y-0.5">
                    {(
                      (entry.result?.results ?? []) as Array<{
                        port: number
                        connected: boolean
                        latencyMs?: number
                        code?: string
                      }>
                    ).map((result) => (
                      <div key={result.port} className="flex justify-between font-mono">
                        <span>{result.port}</span>
                        <span
                          className={result.connected ? 'text-emerald-500' : 'text-destructive'}
                        >
                          {result.connected
                            ? `connected · ${result.latencyMs?.toFixed(1)} ms`
                            : (result.code ?? 'failed')}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : null}
                {entry.error ? <p className="text-destructive">{entry.error}</p> : null}
              </div>
            ))
          ) : (
            <p className="text-xs text-muted-foreground">No connectivity probe yet.</p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ResultsDialog({
  server,
  onOpenChange,
}: {
  server: SpeedtestServerDTO | null
  onOpenChange: (open: boolean) => void
}) {
  const results = useQuery({
    queryKey: ['speedtest-server-results', server?.id],
    queryFn: () => api.get<SpeedtestDTO[]>(`/speedtest/servers/${server?.id}/results?limit=10`),
    enabled: Boolean(server),
  })
  if (!server) return null
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Recent results · {server.name}</DialogTitle>
          <DialogDescription>Newest tests that recorded this server.</DialogDescription>
        </DialogHeader>
        {results.isLoading ? (
          <p className="text-xs text-muted-foreground">Loading…</p>
        ) : results.data?.length ? (
          <div className="max-h-80 overflow-y-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Latency</TableHead>
                  <TableHead>Down</TableHead>
                  <TableHead>Up</TableHead>
                  <TableHead>Ports</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {results.data.map((test) => (
                  <TableRow key={test.id}>
                    <TableCell className="text-[10px]">
                      {formatRelativeTime(test.createdAt)}
                    </TableCell>
                    <TableCell>
                      <Badge variant={test.status === 'completed' ? 'success' : 'outline'}>
                        {test.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="tabular">
                      {test.latencyMs !== null ? `${test.latencyMs.toFixed(1)} ms` : '—'}
                    </TableCell>
                    <TableCell className="tabular">
                      {test.downloadMbps !== null ? `${test.downloadMbps.toFixed(1)}` : '—'}
                    </TableCell>
                    <TableCell className="tabular">
                      {test.uploadMbps !== null ? `${test.uploadMbps.toFixed(1)}` : '—'}
                    </TableCell>
                    <TableCell className="font-mono text-[10px]">
                      {test.downloadPort ?? '—'} / {test.uploadPort ?? '—'}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">No results recorded for this server.</p>
        )}
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
