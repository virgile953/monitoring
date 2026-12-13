import type {
  MachineDetail,
  MachineSummary,
  SpeedtestDTO,
  SpeedtestPhase,
  SpeedtestSelectableProviderId,
} from '@monitoring/protocol'
import {
  DEFAULT_SPEEDTEST_HOST,
  DEFAULT_SPEEDTEST_PORT,
  DEFAULT_SPEEDTEST_PROVIDER_ID,
  SPEEDTEST_DURATION_DEFAULT_SECONDS,
  SPEEDTEST_DURATION_MAX_SECONDS,
  SPEEDTEST_DURATION_MIN_SECONDS,
  SPEEDTEST_PROVIDERS,
  speedtestProvider,
  speedtestProviderLabel,
} from '@monitoring/protocol'
import { formatBytes, formatDate, formatRelativeTime } from '@monitoring/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
  ActivityIcon,
  ChevronDownIcon,
  DownloadIcon,
  GaugeIcon,
  PlayIcon,
  ServerIcon,
  TimerIcon,
  UploadIcon,
  XIcon,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { EmptyState } from '@/components/page'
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
import { useLiveSpeedtest } from '@/hooks/use-live'
import { api, type MachineListResponse, queryKeys } from '@/lib/api'
import { writeMachineTab } from '@/lib/machine-preferences'
import { cn } from '@/lib/utils'

const ACTIVE_STATUSES = new Set(['queued', 'running', 'cancel_requested'])
const LIVE_PHASES: SpeedtestPhase[] = ['latency', 'download', 'upload']

function isActive(test: SpeedtestDTO | null): boolean {
  return Boolean(test && ACTIVE_STATUSES.has(test.status))
}

function statusVariant(
  status: string,
): 'success' | 'warning' | 'destructive' | 'secondary' | 'outline' {
  if (status === 'completed') return 'success'
  if (status === 'running' || status === 'queued') return 'warning'
  if (status === 'cancel_requested') return 'secondary'
  if (status === 'failed' || status === 'timed_out') return 'destructive'
  return 'outline'
}

function niceGaugeMax(value: number): number {
  const steps = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000, 25_000, 50_000]
  const target = Math.max(10, value * 1.1)
  return steps.find((step) => step >= target) ?? 100_000
}

function gaugeValue(test: SpeedtestDTO | null): number {
  if (!test) return 0
  if (test.phase === 'upload') return test.uploadMbps ?? 0
  if (test.phase === 'download') return test.downloadMbps ?? test.points.at(-1)?.mbps ?? 0
  if (test.status === 'completed') return test.downloadMbps ?? test.points.at(-1)?.mbps ?? 0
  return test.points.at(-1)?.mbps ?? 0
}

function phaseLabel(phase: SpeedtestPhase): string {
  if (phase === 'cancel_requested') return 'Cancelling'
  return phase.replaceAll('_', ' ')
}

function portRange(provider: { portMin: number; portMax: number }): string {
  return provider.portMin === provider.portMax
    ? String(provider.portMin)
    : `${provider.portMin}–${provider.portMax}`
}

function portRangeLabel(provider: { portMin: number; portMax: number }): string {
  return provider.portMin === provider.portMax
    ? `port ${provider.portMin}`
    : `ports ${provider.portMin}–${provider.portMax}`
}

function parsedTarget(providerId: SpeedtestSelectableProviderId, portText: string) {
  const provider = speedtestProvider(providerId)
  if (!provider) return null
  const port = Number(portText)
  if (!Number.isInteger(port) || port < provider.portMin || port > provider.portMax) return null
  return { host: provider.host, port, provider }
}

function parseCustomAddress(value: string): { host: string; port: number } | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  let host = ''
  let portText = ''
  const ipv6 = trimmed.match(/^\[([^\]]+)\]:(\d+)$/)
  if (ipv6) {
    host = ipv6[1] ?? ''
    portText = ipv6[2] ?? ''
  } else {
    const separator = trimmed.lastIndexOf(':')
    if (separator <= 0 || separator === trimmed.length - 1) return null
    host = trimmed.slice(0, separator)
    portText = trimmed.slice(separator + 1)
  }
  const port = Number(portText)
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null
  if (!validCustomHost(host)) return null
  return { host, port }
}

function validCustomHost(host: string): boolean {
  if (!host || host.length > 253) return false
  if (host.includes(':')) return true
  if (host.startsWith('-') || host.endsWith('.')) return false
  return host.split('.').every((label) => {
    if (!label || label.length > 63) return false
    if (label.startsWith('-') || label.endsWith('-')) return false
    return /^[A-Za-z0-9-]+$/.test(label)
  })
}

function sourceUnavailableReason(machine: MachineSummary): string | null {
  if (machine.disabled) return 'monitoring disabled'
  if (machine.status !== 'online' && machine.status !== 'degraded') return machine.status
  if (!machine.capabilities.includes('speedtest')) return 'no speedtest capability'
  return null
}

export function SpeedtestPanel({ machine, isAdmin }: { machine: MachineDetail; isAdmin: boolean }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const history = useQuery({
    queryKey: queryKeys.speedtests(machine.id),
    queryFn: () => api.get<SpeedtestDTO[]>(`/machines/${machine.id}/speedtests?limit=20`),
    refetchInterval: (query) => {
      const data = query.state.data as SpeedtestDTO[] | undefined
      return data?.some((test) => test.live) ? 1_000 : 15_000
    },
  })
  const live = useLiveSpeedtest(machine.id)
  const latest = history.data?.[0] ?? null
  const activeFromHistory =
    history.data?.find((test) => isActive(test) && (!live || live.id !== test.id || live.live)) ??
    null
  const active = (live && isActive(live) ? live : null) ?? activeFromHistory
  const liveCandidate = live && (!latest || live.createdAt >= latest.createdAt) ? live : null
  const displayed = active
    ? live && live.id === active.id
      ? live
      : active
    : selectedId
      ? (history.data?.find((test) => test.id === selectedId) ?? liveCandidate ?? latest)
      : (liveCandidate ?? latest)
  const canRun =
    isAdmin &&
    !machine.disabled &&
    (machine.status === 'online' || machine.status === 'degraded') &&
    machine.capabilities.includes('speedtest') &&
    !active
  const runReason = !isAdmin
    ? 'Administrator access is required'
    : machine.disabled
      ? 'Monitoring is disabled for this machine'
      : machine.status !== 'online' && machine.status !== 'degraded'
        ? 'The agent must be online'
        : !machine.capabilities.includes('speedtest')
          ? 'This agent does not advertise the speedtest capability. Update it to a build with speedtest support.'
          : active
            ? 'A speedtest is already running'
            : null

  const cancel = useMutation({
    mutationFn: (testId: string) =>
      api.post<SpeedtestDTO>(`/machines/${machine.id}/speedtests/${testId}/cancel`, {}),
    onSuccess: () => toast.success('Cancellation requested'),
    onError: (error) => toast.error(error.message),
  })

  const points = useMemo(
    () => (displayed?.points ?? []).filter((point) => point.mbps > 0),
    [displayed],
  )
  const maxPoint = points.reduce((maximum, point) => Math.max(maximum, point.mbps), 0)
  const maximum = niceGaugeMax(Math.max(maxPoint, gaugeValue(displayed)))
  const value = gaugeValue(displayed)
  const ratio = Math.min(1, maximum > 0 ? value / maximum : 0)
  const activeTest = isActive(displayed)
  const phase = displayed?.phase ?? 'queued'
  const phaseIndex = LIVE_PHASES.indexOf(phase)
  const displayedProvider = displayed ? speedtestProvider(displayed.provider) : undefined
  const displayedHost = displayed?.targetHost
    ? `${displayed.targetHost}:${displayed.targetPort}`
    : null
  const iperf3Missing = Boolean(
    displayed?.error &&
      /iperf3[^\n]*(not installed|not found|install iperf3)/i.test(displayed.error),
  )

  return (
    <div className="space-y-2" data-testid="speedtest-panel">
      <Card className="overflow-hidden">
        <CardHeader className="pb-1">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-1.5 text-sm">
                <GaugeIcon className="size-4" /> Speedtest
              </CardTitle>
              <CardDescription>
                Manual per-machine test executed by the agent with iperf3 against an external
                server. Results are stored for the source machine that runs the test.
              </CardDescription>
            </div>
            <div className="flex items-center gap-1.5">
              {active && isAdmin ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={cancel.isPending || displayed?.status === 'cancel_requested'}
                  onClick={() => active && cancel.mutate(active.id)}
                >
                  <XIcon /> {displayed?.status === 'cancel_requested' ? 'Cancelling…' : 'Cancel'}
                </Button>
              ) : null}
              <Button
                size="sm"
                disabled={!canRun}
                title={runReason ?? 'Configure and start a speedtest'}
                onClick={() => setDialogOpen(true)}
              >
                <PlayIcon /> Run speedtest
              </Button>
            </div>
          </div>
          {runReason ? (
            <p className="text-[10px] text-muted-foreground" data-testid="speedtest-reason">
              {runReason}
            </p>
          ) : null}
        </CardHeader>
        <CardContent className="p-3 pt-1">
          <div className="grid gap-3 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
            <div className="flex flex-col items-center">
              <SpeedGauge value={value} maximum={maximum} ratio={ratio} active={activeTest} />
              <div className="-mt-3 flex flex-wrap items-center justify-center gap-1.5">
                {activeTest ? (
                  <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                    {phaseLabel(phase)}
                  </span>
                ) : null}
                {displayed?.status === 'completed' ? (
                  <Badge variant="success">complete</Badge>
                ) : displayed ? (
                  <Badge variant={statusVariant(displayed.status)}>
                    {displayed.status.replaceAll('_', ' ')}
                  </Badge>
                ) : (
                  <Badge variant="outline">idle</Badge>
                )}
                {activeTest ? (
                  <span className="text-[10px] tabular text-muted-foreground">
                    {Math.round((displayed?.progress ?? 0) * 100)}%
                  </span>
                ) : null}
              </div>
            </div>

            <div className="flex flex-col justify-between gap-2">
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                <Stat
                  icon={<TimerIcon />}
                  label="Latency"
                  value={
                    displayed?.latencyMs !== null && displayed?.latencyMs !== undefined
                      ? `${displayed.latencyMs.toFixed(1)} ms`
                      : '—'
                  }
                />
                <Stat
                  icon={<ActivityIcon />}
                  label="Jitter"
                  value={
                    displayed?.jitterMs !== null && displayed?.jitterMs !== undefined
                      ? `${displayed.jitterMs.toFixed(1)} ms`
                      : '—'
                  }
                />
                <Stat
                  icon={<DownloadIcon />}
                  label="Download"
                  value={
                    displayed?.downloadMbps !== null && displayed?.downloadMbps !== undefined
                      ? `${displayed.downloadMbps.toFixed(1)} Mbps`
                      : '—'
                  }
                  active={phase === 'download'}
                />
                <Stat
                  icon={<UploadIcon />}
                  label="Upload"
                  value={
                    displayed?.uploadMbps !== null && displayed?.uploadMbps !== undefined
                      ? `${displayed.uploadMbps.toFixed(1)} Mbps`
                      : '—'
                  }
                  active={phase === 'upload'}
                />
              </div>
              <div className="flex items-center gap-1">
                {LIVE_PHASES.map((item, index) => (
                  <div key={item} className="flex flex-1 items-center gap-1">
                    <div
                      className={cn(
                        'h-1.5 flex-1 rounded-full transition-colors duration-200',
                        (phaseIndex >= index && phaseIndex >= 0) ||
                          displayed?.status === 'completed'
                          ? 'bg-[var(--chart-2)]'
                          : 'bg-muted',
                      )}
                    />
                    <span
                      className={cn(
                        'text-[9px] uppercase tracking-wider',
                        phaseIndex === index ? 'text-foreground' : 'text-muted-foreground',
                      )}
                    >
                      {item}
                    </span>
                  </div>
                ))}
              </div>
              <SpeedChart points={points} maximum={maximum} />
            </div>
          </div>

          {displayed?.error ? (
            <div
              className={cn(
                'mt-2 rounded-md border px-2 py-1.5 text-[11px]',
                displayed.status === 'completed'
                  ? 'border-amber-500/30 bg-amber-500/5 text-amber-600 dark:text-amber-400'
                  : 'border-destructive/30 bg-destructive/5 text-destructive',
              )}
            >
              <div>{displayed.error}</div>
              {iperf3Missing ? (
                <div className="mt-1 text-[10px] opacity-80">
                  Install iperf3 on {machine.displayName} (for example{' '}
                  <code className="rounded bg-black/10 px-1">apt install iperf3</code>) and retry.
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="mt-2 space-y-0.5 text-[10px] text-muted-foreground">
            <div>
              <span className="font-medium text-foreground">Source:</span> {machine.displayName}
              {machine.hostname ? ` · ${machine.hostname}` : ''}
            </div>
            <div>
              <span className="font-medium text-foreground">Target:</span>{' '}
              {displayed
                ? `${displayedProvider?.displayName ?? speedtestProviderLabel(displayed.provider)}${
                    displayedHost ? ` · ${displayedHost}` : ''
                  }${displayedProvider?.capacity ? ` · ${displayedProvider.capacity}` : ''} · ${displayed.mode}`
                : `Scaleway – Vitry · ${DEFAULT_SPEEDTEST_HOST}:${DEFAULT_SPEEDTEST_PORT} · 100 Gbps · iperf3`}
            </div>
            <div>
              Duration: {displayed?.durationSeconds ?? SPEEDTEST_DURATION_DEFAULT_SECONDS}s per
              direction. External iperf3 servers are shared public infrastructure and may rate-limit
              repeated runs.
            </div>
            <div>
              {displayed?.mode === 'http'
                ? `Legacy HTTP caps: ${formatBytes(displayed.limits.maxDownloadBytes)} down · ${formatBytes(displayed.limits.maxUploadBytes)} up.`
                : 'iperf3 runs one TCP stream per direction; the advertised provider capacity is not a guarantee.'}
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-1">
          <CardTitle className="text-xs">Speedtest history</CardTitle>
          <CardDescription>Persisted results for this machine, newest first.</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {history.isError ? (
            <p className="p-3 text-xs text-destructive">
              Unable to load speedtest history: {history.error.message}
            </p>
          ) : history.isLoading ? (
            <p className="p-3 text-xs text-muted-foreground">Loading history…</p>
          ) : history.data?.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-muted/40 text-left text-[10px] uppercase tracking-wider text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">When</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2 font-medium">Latency</th>
                    <th className="px-3 py-2 font-medium">Download</th>
                    <th className="px-3 py-2 font-medium">Upload</th>
                    <th className="px-3 py-2 font-medium">Source</th>
                    <th className="px-3 py-2 font-medium">Target</th>
                    <th className="px-3 py-2 font-medium" />
                  </tr>
                </thead>
                <tbody>
                  {history.data.map((test) => (
                    <tr
                      key={test.id}
                      className={cn('border-t', displayed?.id === test.id && 'bg-muted/30')}
                    >
                      <td className="whitespace-nowrap px-3 py-1.5">
                        <div>{formatRelativeTime(test.createdAt)}</div>
                        <div className="text-[10px] text-muted-foreground">
                          {formatDate(test.createdAt)}
                        </div>
                      </td>
                      <td className="px-3 py-1.5">
                        <Badge variant={statusVariant(test.status)}>{phaseLabel(test.phase)}</Badge>
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 tabular">
                        {test.latencyMs !== null ? `${test.latencyMs.toFixed(1)} ms` : '—'}
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 tabular">
                        {test.downloadMbps !== null ? `${test.downloadMbps.toFixed(1)} Mbps` : '—'}
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 tabular">
                        {test.uploadMbps !== null ? `${test.uploadMbps.toFixed(1)} Mbps` : '—'}
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5">{machine.displayName}</td>
                      <td
                        className="max-w-64 px-3 py-1.5 text-[10px] text-muted-foreground"
                        title={test.target}
                      >
                        <div className="font-medium text-foreground">
                          {speedtestProviderLabel(test.provider)}
                        </div>
                        <div className="truncate">
                          {test.targetHost ? `${test.targetHost}:${test.targetPort}` : test.target}
                          {test.durationSeconds ? ` · ${test.durationSeconds}s` : ''}
                          {test.mode ? ` · ${test.mode}` : ''}
                        </div>
                      </td>
                      <td className="px-3 py-1.5 text-right">
                        {test.live ? (
                          <Badge variant="warning">live</Badge>
                        ) : (
                          <Button size="sm" variant="ghost" onClick={() => setSelectedId(test.id)}>
                            View
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState
              title="No speedtests yet"
              description="Run a speedtest to record latency, download and upload for this machine."
            />
          )}
        </CardContent>
      </Card>

      <SpeedtestStartDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        machine={machine}
        defaultDurationSeconds={
          latest?.limits.defaultDurationSeconds ?? SPEEDTEST_DURATION_DEFAULT_SECONDS
        }
        onStarted={(test) => {
          setSelectedId(null)
          void queryClient.invalidateQueries({ queryKey: queryKeys.speedtests(test.machineId) })
          if (test.machineId !== machine.id) {
            if (typeof window !== 'undefined') {
              try {
                writeMachineTab(window.sessionStorage, test.machineId, 'speedtest')
              } catch {
                // Ignore blocked storage; the navigation still lands on the machine.
              }
            }
            void navigate({
              to: '/machines/$machineId',
              params: { machineId: test.machineId },
            })
          }
        }}
      />
    </div>
  )
}

function SpeedtestStartDialog({
  open,
  onOpenChange,
  machine,
  defaultDurationSeconds,
  onStarted,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  machine: MachineDetail
  defaultDurationSeconds: number
  onStarted: (test: SpeedtestDTO) => void
}) {
  const queryClient = useQueryClient()
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [providerId, setProviderId] = useState<SpeedtestSelectableProviderId>(
    DEFAULT_SPEEDTEST_PROVIDER_ID,
  )
  const [portText, setPortText] = useState(String(DEFAULT_SPEEDTEST_PORT))
  const [customAddress, setCustomAddress] = useState(
    `${DEFAULT_SPEEDTEST_HOST}:${DEFAULT_SPEEDTEST_PORT}`,
  )
  const [durationText, setDurationText] = useState(String(defaultDurationSeconds))
  const [sourceId, setSourceId] = useState(machine.id)

  useEffect(() => {
    if (!open) return
    setAdvancedOpen(false)
    setProviderId(DEFAULT_SPEEDTEST_PROVIDER_ID)
    setPortText(String(DEFAULT_SPEEDTEST_PORT))
    setCustomAddress(`${DEFAULT_SPEEDTEST_HOST}:${DEFAULT_SPEEDTEST_PORT}`)
    setDurationText(String(defaultDurationSeconds))
    setSourceId(machine.id)
  }, [open, machine.id, defaultDurationSeconds])

  const machineList = useQuery({
    queryKey: queryKeys.machines,
    queryFn: () => api.get<MachineListResponse>('/machines'),
    enabled: open,
    refetchInterval: open ? 15_000 : false,
  })
  const sourceHistory = useQuery({
    queryKey: [...queryKeys.speedtests(sourceId), 'active-check'],
    queryFn: () => api.get<SpeedtestDTO[]>(`/machines/${sourceId}/speedtests?limit=5`),
    enabled: open && Boolean(sourceId),
    refetchInterval: open ? 5_000 : false,
  })

  const machines = useMemo(() => {
    const rows = machineList.data?.machines ?? []
    return [...rows].sort((left, right) => {
      if (left.id === machine.id) return -1
      if (right.id === machine.id) return 1
      const leftUnavailable = sourceUnavailableReason(left) ? 1 : 0
      const rightUnavailable = sourceUnavailableReason(right) ? 1 : 0
      return leftUnavailable - rightUnavailable || left.displayName.localeCompare(right.displayName)
    })
  }, [machineList.data, machine.id])

  const provider = providerId === 'custom' ? undefined : speedtestProvider(providerId)
  const customTarget = providerId === 'custom' ? parseCustomAddress(customAddress) : null
  const target = provider ? parsedTarget(providerId, portText) : customTarget
  const targetHost = target?.host ?? null
  const targetPort = target?.port ?? null
  const duration = Number(durationText)
  const durationValid =
    Number.isInteger(duration) &&
    duration >= SPEEDTEST_DURATION_MIN_SECONDS &&
    duration <= SPEEDTEST_DURATION_MAX_SECONDS
  const source = machines.find((candidate) => candidate.id === sourceId)
  const sourceReason = source ? sourceUnavailableReason(source) : 'machine list is loading'
  const sourceActive = sourceHistory.data?.some((test) => ACTIVE_STATUSES.has(test.status)) ?? false
  const targetError = !target
    ? providerId === 'custom'
      ? 'Enter a host and port, for example speed.example.net:5200'
      : provider
        ? `${provider.displayName} supports TCP ports ${portRange(provider)}`
        : 'Select a target'
    : null
  const durationError = durationValid
    ? null
    : `Use a whole number between ${SPEEDTEST_DURATION_MIN_SECONDS} and ${SPEEDTEST_DURATION_MAX_SECONDS} seconds`
  const sourceError = sourceReason
    ? `${source?.displayName ?? 'The selected machine'} cannot run a speedtest: ${sourceReason}`
    : sourceActive
      ? 'A speedtest is already running on the selected machine'
      : null
  const validationError = targetError ?? durationError ?? sourceError
  const canSubmit = !validationError && !sourceActive && Boolean(source) && !sourceReason

  const start = useMutation({
    mutationFn: () => {
      if (!target || !source || !durationValid) throw new Error('Invalid speedtest configuration')
      return api.post<SpeedtestDTO>(`/machines/${source.id}/speedtests`, {
        provider: providerId,
        ...(providerId === 'custom' ? { host: target.host } : {}),
        port: target.port,
        durationSeconds: duration,
        mode: 'iperf3',
      })
    },
    onSuccess: (test) => {
      toast.success(`Speedtest started on ${source?.displayName ?? 'machine'}`)
      void queryClient.invalidateQueries({ queryKey: queryKeys.speedtests(test.machineId) })
      onOpenChange(false)
      onStarted(test)
    },
    onError: (error) => toast.error(error.message),
  })

  const providerDisplay = provider?.displayName ?? 'Custom server'
  const providerCapacity = provider?.capacity ?? 'Custom target'

  function changeProvider(value: string) {
    const next = value as SpeedtestSelectableProviderId
    setProviderId(next)
    const definition = speedtestProvider(next)
    if (definition) {
      setPortText(String(definition.defaultPort))
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl" data-testid="speedtest-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ServerIcon className="size-4" /> Run speedtest
          </DialogTitle>
          <DialogDescription>
            Confirm the source machine and external iperf3 target. The test downloads and uploads
            for the configured duration on each direction, and results are stored for the source
            machine.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-1.5 rounded-md border border-border/60 bg-muted/20 px-3 py-2 text-xs">
          <div>
            <span className="text-muted-foreground">Source:</span>{' '}
            <span className="font-medium">{source?.displayName ?? machine.displayName}</span>
            {source ? ` · ${source.status}` : ''}
          </div>
          <div data-testid="speedtest-target-summary">
            <span className="text-muted-foreground">Target:</span>{' '}
            <span className="font-medium">{providerDisplay}</span>
            {` · ${providerCapacity} · ${targetHost ?? '—'}:${targetPort ?? '—'} · iperf3`}
          </div>
          <div>
            <span className="text-muted-foreground">Duration:</span>{' '}
            <span className="font-medium">{durationValid ? `${duration}s` : durationText}</span> per
            direction
          </div>
        </div>

        <p className="text-[10px] text-muted-foreground">
          The public servers are shared infrastructure and may rate-limit repeated runs. The source
          agent needs the <code className="rounded bg-black/10 px-1">iperf3</code> binary installed.
        </p>

        <div>
          <button
            type="button"
            aria-expanded={advancedOpen}
            aria-controls="speedtest-advanced-options"
            data-testid="speedtest-advanced-toggle"
            className="flex w-full items-center justify-between rounded-md border border-border/60 px-2.5 py-1.5 text-xs font-medium hover:bg-muted/40"
            onClick={() => setAdvancedOpen((value) => !value)}
          >
            <span>Advanced options</span>
            <ChevronDownIcon
              className={cn('size-3.5 transition-transform', advancedOpen && 'rotate-180')}
            />
          </button>

          {advancedOpen ? (
            <div
              id="speedtest-advanced-options"
              data-testid="speedtest-advanced"
              className="mt-2 space-y-3 rounded-md border border-border/60 p-3"
            >
              <div className="space-y-1">
                <Label htmlFor="speedtest-provider">Remote server</Label>
                <Select value={providerId} onValueChange={changeProvider}>
                  <SelectTrigger
                    id="speedtest-provider"
                    aria-label="Speedtest provider"
                    data-testid="speedtest-provider"
                    className="w-full"
                  >
                    <SelectValue placeholder="Select a provider" />
                  </SelectTrigger>
                  <SelectContent>
                    {SPEEDTEST_PROVIDERS.map((entry) => (
                      <SelectItem key={entry.id} value={entry.id} textValue={entry.displayName}>
                        <span className="flex flex-col items-start">
                          <span>
                            {entry.displayName} · {entry.capacity}
                          </span>
                          <span className="text-[10px] text-muted-foreground">
                            {entry.host}:{entry.defaultPort} · {portRangeLabel(entry)}
                          </span>
                        </span>
                      </SelectItem>
                    ))}
                    <SelectItem value="custom" textValue="Custom server">
                      <span className="flex flex-col items-start">
                        <span>Custom server</span>
                        <span className="text-[10px] text-muted-foreground">
                          Enter any host and TCP port
                        </span>
                      </span>
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {providerId === 'custom' ? (
                <div className="space-y-1">
                  <Label htmlFor="speedtest-custom-address">Custom address</Label>
                  <Input
                    id="speedtest-custom-address"
                    data-testid="speedtest-custom-address"
                    aria-label="Custom server address"
                    placeholder="host:port, for example speed.example.net:5200"
                    value={customAddress}
                    onChange={(event) => setCustomAddress(event.target.value)}
                  />
                  <p className="text-[10px] text-muted-foreground">Required format: host:port</p>
                </div>
              ) : (
                <div className="space-y-1">
                  <Label htmlFor="speedtest-port">Port</Label>
                  <Input
                    id="speedtest-port"
                    data-testid="speedtest-port"
                    aria-label="Server port"
                    type="number"
                    min={provider?.portMin}
                    max={provider?.portMax}
                    value={portText}
                    disabled={Boolean(provider && provider.portMin === provider.portMax)}
                    onChange={(event) => setPortText(event.target.value)}
                  />
                  <p className="text-[10px] text-muted-foreground">
                    {provider
                      ? `Supported ports: ${portRange(provider)} (default ${provider.defaultPort})`
                      : ''}
                  </p>
                </div>
              )}

              <div className="space-y-1">
                <Label htmlFor="speedtest-duration">Test duration (seconds)</Label>
                <Input
                  id="speedtest-duration"
                  data-testid="speedtest-duration"
                  aria-label="Test duration in seconds"
                  type="number"
                  min={SPEEDTEST_DURATION_MIN_SECONDS}
                  max={SPEEDTEST_DURATION_MAX_SECONDS}
                  value={durationText}
                  onChange={(event) => setDurationText(event.target.value)}
                />
                <p className="text-[10px] text-muted-foreground">
                  Each direction runs for this many seconds (limited by total timeout).
                </p>
              </div>

              <div className="space-y-1">
                <Label htmlFor="speedtest-source">Source machine</Label>
                <Select value={sourceId} onValueChange={setSourceId}>
                  <SelectTrigger
                    id="speedtest-source"
                    aria-label="Source machine"
                    data-testid="speedtest-source"
                    className="w-full"
                  >
                    <SelectValue placeholder="Select a machine" />
                  </SelectTrigger>
                  <SelectContent>
                    {machines.map((candidate) => {
                      const reason = sourceUnavailableReason(candidate)
                      return (
                        <SelectItem
                          key={candidate.id}
                          value={candidate.id}
                          disabled={reason !== null}
                          textValue={candidate.displayName}
                        >
                          <span className="flex flex-col items-start">
                            <span>
                              {candidate.displayName}
                              {candidate.id === machine.id ? ' (current)' : ''}
                            </span>
                            <span className="text-[10px] text-muted-foreground">
                              {candidate.hostname || candidate.id} · {candidate.status}
                              {reason ? ` · ${reason}` : ' · speedtest ready'}
                            </span>
                          </span>
                        </SelectItem>
                      )
                    })}
                  </SelectContent>
                </Select>
                <p className="text-[10px] text-muted-foreground">
                  The test runs on this machine's agent and results are stored for it. Offline
                  machines and agents without the speedtest capability cannot be selected.
                </p>
              </div>
            </div>
          ) : null}
        </div>

        {validationError ? (
          <p className="text-xs text-destructive" data-testid="speedtest-validation">
            {validationError}
          </p>
        ) : null}

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            data-testid="speedtest-start"
            disabled={!canSubmit || start.isPending}
            onClick={() => start.mutate()}
          >
            <PlayIcon /> {start.isPending ? 'Starting…' : 'Start speedtest'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Stat({
  icon,
  label,
  value,
  active,
}: {
  icon: React.ReactNode
  label: string
  value: string
  active?: boolean
}) {
  return (
    <div
      className={cn(
        'rounded-md border border-border/60 px-2 py-1.5 transition-colors duration-200',
        active && 'border-[var(--chart-2)]/50 bg-[var(--chart-2)]/5',
      )}
    >
      <div className="flex items-center gap-1 text-[9px] uppercase tracking-wider text-muted-foreground">
        <span className="[&_svg]:size-3">{icon}</span>
        {label}
      </div>
      <div className="mt-0.5 text-sm font-semibold tabular">{value}</div>
    </div>
  )
}

function SpeedGauge({
  value,
  maximum,
  ratio,
  active,
}: {
  value: number
  maximum: number
  ratio: number
  active: boolean
}) {
  return (
    <div className="relative mx-auto w-full max-w-[300px]">
      <svg
        viewBox="0 0 260 148"
        role="img"
        aria-label={`Current speed gauge, maximum ${Math.round(maximum)} Mbps`}
      >
        <defs>
          <linearGradient id="speedtest-gauge" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="var(--chart-2)" />
            <stop offset="60%" stopColor="var(--chart-1)" />
            <stop offset="100%" stopColor="var(--chart-4)" />
          </linearGradient>
        </defs>
        <path
          d="M 30 130 A 100 100 0 0 1 230 130"
          fill="none"
          stroke="currentColor"
          className="text-muted"
          strokeWidth={13}
          strokeLinecap="round"
          pathLength={100}
        />
        <path
          d="M 30 130 A 100 100 0 0 1 230 130"
          fill="none"
          stroke="url(#speedtest-gauge)"
          strokeWidth={13}
          strokeLinecap="round"
          pathLength={100}
          strokeDasharray={`${ratio * 100} 100`}
          className="transition-all duration-200 ease-out"
        />
      </svg>
      <div className="absolute inset-x-0 bottom-6 flex flex-col items-center">
        <div
          className={cn(
            'text-4xl font-semibold tabular transition-all duration-200',
            active && 'text-[var(--chart-2)]',
          )}
          data-testid="speedtest-current"
        >
          {value > 0 ? value.toFixed(1) : '0.0'}
        </div>
        <div className="-mt-1 text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
          Mbps
        </div>
      </div>
    </div>
  )
}

function SpeedChart({ points, maximum }: { points: SpeedtestDTO['points']; maximum: number }) {
  const width = 600
  const height = 120
  const padding = 6
  if (points.length < 2) {
    return (
      <div className="flex h-[120px] items-center justify-center rounded-md border border-dashed border-border/60 text-[10px] text-muted-foreground">
        The live graph appears after the first measurements.
      </div>
    )
  }
  const first = points[0]?.t ?? 0
  const last = points.at(-1)?.t ?? first + 1
  const span = Math.max(1, last - first)
  const plotted = points.map((point) => ({
    phase: point.phase,
    x: padding + ((point.t - first) / span) * (width - padding * 2),
    y: height - padding - Math.min(1, point.mbps / maximum) * (height - padding * 2),
  }))
  const segments: Array<{ phase: SpeedtestPhase; coords: string }> = []
  for (const point of plotted) {
    const current = segments.at(-1)
    const coordinate = `${point.x.toFixed(1)},${point.y.toFixed(1)}`
    if (current && current.phase === point.phase) {
      current.coords += ` ${coordinate}`
    } else {
      segments.push({ phase: point.phase, coords: coordinate })
    }
  }
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="h-[120px] w-full rounded-md border border-border/60"
      role="img"
      aria-label="Live speed graph"
      preserveAspectRatio="none"
    >
      {segments.map((segment, index) =>
        segment.coords.includes(' ') ? (
          <polyline
            key={`${segment.phase}-${index}`}
            points={segment.coords}
            fill="none"
            stroke={phaseColor(segment.phase)}
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ) : null,
      )}
      {plotted.map((point, index) => (
        <circle key={index} cx={point.x} cy={point.y} r={2.5} fill={phaseColor(point.phase)} />
      ))}
    </svg>
  )
}

function phaseColor(phase: SpeedtestPhase): string {
  if (phase === 'upload') return 'var(--chart-4)'
  if (phase === 'latency') return 'var(--chart-3)'
  return 'var(--chart-2)'
}
