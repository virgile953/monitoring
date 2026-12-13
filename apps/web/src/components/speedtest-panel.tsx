import type {
  MachineDetail,
  MachineSummary,
  SpeedtestAttempt,
  SpeedtestDTO,
  SpeedtestMachineDefaultsDTO,
  SpeedtestPhase,
  SpeedtestPreviewDTO,
  SpeedtestServerDTO,
  SpeedtestServerFallbackEvent,
  SpeedtestSettingsDTO,
} from '@monitoring/protocol'
import {
  formatSpeedtestCapacity,
  parsePortExpression,
  SPEEDTEST_ERROR_LABELS,
  SPEEDTEST_IP_VERSIONS,
  SPEEDTEST_SERVER_SELECTION_STRATEGIES,
  SPEEDTEST_TRANSPORTS,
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
  Settings2Icon,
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
const LIVE_PHASES: SpeedtestPhase[] = ['selecting', 'latency', 'download', 'upload']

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
  if (phase === 'selecting') return 'Finding server'
  return phase.replaceAll('_', ' ')
}

function serverLabel(test: SpeedtestDTO | null): string {
  if (!test) return 'Automatic selection'
  if (test.serverName) return test.serverName
  if (test.serverId) return speedtestProviderLabel(test.serverId)
  if (test.provider === 'internal-http' || test.provider === 'monitoring-server') {
    return 'Internal HTTP'
  }
  if (test.targetKind === 'custom') return 'Custom server'
  return speedtestProviderLabel(test.provider)
}

function sourceUnavailableReason(machine: MachineSummary): string | null {
  if (machine.disabled) return 'monitoring disabled'
  if (machine.status !== 'online' && machine.status !== 'degraded') return machine.status
  if (!machine.capabilities.includes('speedtest')) return 'no speedtest capability'
  return null
}

function errorLabel(code: string | null): string | null {
  if (!code) return null
  return SPEEDTEST_ERROR_LABELS[code as keyof typeof SPEEDTEST_ERROR_LABELS] ?? code
}

export function SpeedtestPanel({ machine, isAdmin }: { machine: MachineDetail; isAdmin: boolean }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [dialogOpen, setDialogOpen] = useState(false)
  const [defaultsOpen, setDefaultsOpen] = useState(false)
  const [selectedTest, setSelectedTest] = useState<SpeedtestDTO | null>(null)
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
    : (selectedTest ?? liveCandidate ?? latest)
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
  const iperf3Missing = Boolean(
    displayed?.error &&
      /iperf3[^\n]*(not installed|not found|install iperf3)/i.test(displayed.error),
  )
  const selectedPort = displayed?.downloadPort ?? displayed?.uploadPort ?? null
  const endpoint = displayed
    ? `${displayed.targetHost}:${selectedPort ?? displayed.targetPort}`
    : null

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
                Manual per-machine test executed by the agent. External iPerf3 over TCP is the
                default; internal HTTP remains available as an alternative.
              </CardDescription>
            </div>
            <div className="flex items-center gap-1.5">
              {isAdmin ? (
                <Button size="sm" variant="ghost" onClick={() => setDefaultsOpen(true)}>
                  <Settings2Icon /> Defaults
                </Button>
              ) : null}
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
                      {item === 'selecting' ? 'find' : item}
                    </span>
                  </div>
                ))}
              </div>
              <SpeedChart points={points} maximum={maximum} />
            </div>
          </div>

          {activeTest && phase === 'selecting' ? (
            <p className="mt-2 text-[11px] text-muted-foreground">
              Finding an available server and port…
            </p>
          ) : null}

          <AttemptLog
            attempts={displayed?.attempts ?? []}
            fallbacks={displayed?.serverFallbacks ?? []}
            active={activeTest}
          />

          {displayed?.error ? (
            <div
              className={cn(
                'mt-2 rounded-md border px-2 py-1.5 text-[11px]',
                displayed.status === 'completed'
                  ? 'border-amber-500/30 bg-amber-500/5 text-amber-600 dark:text-amber-400'
                  : 'border-destructive/30 bg-destructive/5 text-destructive',
              )}
            >
              {displayed.errorCode ? (
                <Badge variant="outline" className="mr-1.5">
                  {errorLabel(displayed.errorCode)}
                </Badge>
              ) : null}
              <span>{displayed.error}</span>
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
              <span className="font-medium text-foreground">Server:</span>{' '}
              {displayed
                ? `${serverLabel(displayed)}${endpoint ? ` · ${endpoint}` : ''} · ${displayed.mode === 'http' ? 'internal HTTP' : displayed.transport}`
                : 'Automatic selection · TCP · France preferred'}
            </div>
            {displayed?.downloadPort || displayed?.uploadPort ? (
              <div>
                Ports: download {displayed.downloadPort ?? '—'} · upload{' '}
                {displayed.uploadPort ?? '—'}
                {displayed.selectionMs !== null ? ` · selected in ${displayed.selectionMs} ms` : ''}
              </div>
            ) : null}
            <div>
              Duration: {displayed?.downloadDurationSeconds ?? displayed?.durationSeconds ?? 10}s
              download · {displayed?.uploadDurationSeconds ?? displayed?.durationSeconds ?? 10}s
              upload
              {displayed?.configSnapshot
                ? ` · warm-up ${displayed.configSnapshot.warmupSeconds}s · ${displayed.configSnapshot.streams} streams`
                : ''}
            </div>
            {displayed?.estimatedTrafficBytes !== null && displayed?.estimatedTrafficBytes ? (
              <div>Estimated payload: {formatBytes(displayed.estimatedTrafficBytes)}</div>
            ) : null}
            <div>
              External servers are shared public infrastructure. Advertised capacity is not a
              guarantee and repeated runs may be rate-limited.
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-1">
          <CardTitle className="text-xs">Speedtest history</CardTitle>
          <CardDescription>
            Persisted results with the actual server, ports and effective settings at test start.
          </CardDescription>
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
                    <th className="px-3 py-2 font-medium">Server</th>
                    <th className="px-3 py-2 font-medium">Ports</th>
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
                      <td className="max-w-56 px-3 py-1.5 text-[10px] text-muted-foreground">
                        <div className="font-medium text-foreground">{serverLabel(test)}</div>
                        <div className="truncate">
                          {test.targetHost || test.target}
                          {test.transport ? ` · ${test.transport}` : ''}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 font-mono text-[10px]">
                        {test.downloadPort ?? '—'} / {test.uploadPort ?? '—'}
                      </td>
                      <td className="px-3 py-1.5 text-right">
                        {test.live ? (
                          <Badge variant="warning">live</Badge>
                        ) : (
                          <Button size="sm" variant="ghost" onClick={() => setSelectedTest(test)}>
                            Details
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
        onStarted={(test) => {
          setSelectedTest(null)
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
      <MachineDefaultsDialog open={defaultsOpen} machine={machine} onOpenChange={setDefaultsOpen} />
      <SpeedtestDetailsDialog
        test={selectedTest}
        machineName={machine.displayName}
        onOpenChange={(open) => {
          if (!open) setSelectedTest(null)
        }}
      />
    </div>
  )
}

function AttemptLog({
  attempts,
  fallbacks,
  active,
}: {
  attempts: SpeedtestAttempt[]
  fallbacks: SpeedtestServerFallbackEvent[]
  active: boolean
}) {
  const [open, setOpen] = useState(false)
  if (!attempts.length && !fallbacks.length) return null
  return (
    <div className="mt-2 rounded-md border border-border/60">
      <button
        type="button"
        className="flex w-full items-center justify-between px-2 py-1.5 text-[11px] font-medium hover:bg-muted/40"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        <span>
          Connection attempts · {attempts.length}
          {active ? ' (live)' : ''}
        </span>
        <ChevronDownIcon className={cn('size-3.5 transition-transform', open && 'rotate-180')} />
      </button>
      {open ? (
        <div className="space-y-1 border-t px-2 py-1.5 text-[10px]">
          {attempts.map((attempt, index) => (
            <div
              key={`${attempt.at}-${attempt.serverId}-${attempt.port}-${index}`}
              className="flex items-center justify-between gap-2 font-mono"
            >
              <span className="truncate">
                {attempt.serverName || attempt.host} · {attempt.port}
              </span>
              <span className={attempt.connected ? 'text-emerald-500' : 'text-muted-foreground'}>
                {attempt.connected
                  ? 'Connected'
                  : `${attempt.reason}${attempt.code ? ` (${attempt.code})` : ''}`}
              </span>
            </div>
          ))}
          {fallbacks.map((fallback, index) => (
            <div key={`${fallback.at}-${index}`} className="text-amber-600 dark:text-amber-400">
              Server fallback: {fallback.fromServerName} → {fallback.toServerName} (
              {fallback.reason})
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function SpeedtestStartDialog({
  open,
  onOpenChange,
  machine,
  onStarted,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  machine: MachineDetail
  onStarted: (test: SpeedtestDTO) => void
}) {
  const queryClient = useQueryClient()
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [provider, setProvider] = useState<'external-iperf3' | 'internal-http' | 'custom'>(
    'external-iperf3',
  )
  const [serverSelection, setServerSelection] =
    useState<SpeedtestSettingsDTO['serverSelection']>('automatic')
  const [serverId, setServerId] = useState('')
  const [portExpression, setPortExpression] = useState('')
  const [customHost, setCustomHost] = useState('')
  const [customPorts, setCustomPorts] = useState('5200-5209')
  const [transport, setTransport] = useState<'tcp' | 'udp'>('tcp')
  const [direction, setDirection] = useState<'both' | 'download' | 'upload'>('both')
  const [downloadDuration, setDownloadDuration] = useState('10')
  const [uploadDuration, setUploadDuration] = useState('10')
  const [warmup, setWarmup] = useState('2')
  const [streams, setStreams] = useState('4')
  const [reportingInterval, setReportingInterval] = useState('500')
  const [ipVersion, setIpVersion] = useState<'auto' | '4' | '6'>('auto')
  const [interfaceName, setInterfaceName] = useState('')
  const [connectionTimeout, setConnectionTimeout] = useState('3000')
  const [sourceId, setSourceId] = useState(machine.id)
  const [confirmHighBandwidth, setConfirmHighBandwidth] = useState(false)
  const [initialized, setInitialized] = useState(false)

  useEffect(() => {
    if (!open) return
    setAdvancedOpen(false)
    setProvider('external-iperf3')
    setServerSelection('automatic')
    setServerId('')
    setPortExpression('')
    setCustomHost('')
    setCustomPorts('5200-5209')
    setTransport('tcp')
    setDirection('both')
    setDownloadDuration('10')
    setUploadDuration('10')
    setWarmup('2')
    setStreams('4')
    setReportingInterval('500')
    setIpVersion('auto')
    setInterfaceName('')
    setConnectionTimeout('3000')
    setSourceId(machine.id)
    setConfirmHighBandwidth(false)
    setInitialized(false)
  }, [open, machine.id])

  const machineList = useQuery({
    queryKey: queryKeys.machines,
    queryFn: () => api.get<MachineListResponse>('/machines'),
    enabled: open,
    refetchInterval: open ? 15_000 : false,
  })
  const servers = useQuery({
    queryKey: ['speedtest-servers'],
    queryFn: () => api.get<SpeedtestServerDTO[]>('/speedtest/servers'),
    enabled: open,
  })
  const sourceHistory = useQuery({
    queryKey: [...queryKeys.speedtests(sourceId), 'active-check'],
    queryFn: () => api.get<SpeedtestDTO[]>(`/machines/${sourceId}/speedtests?limit=5`),
    enabled: open && Boolean(sourceId),
    refetchInterval: open ? 5_000 : false,
  })
  const overrides = useMemo(
    () => ({
      provider,
      ...(provider === 'external-iperf3'
        ? {
            serverSelection,
            ...(serverSelection === 'manual' && serverId ? { preferredServerId: serverId } : {}),
            ...(portExpression.trim() ? { portExpression: portExpression.trim() } : {}),
          }
        : {}),
      ...(provider === 'custom' ? { host: customHost, portExpression: customPorts } : {}),
      ...(provider === 'internal-http' ? { mode: 'http' as const } : {}),
      transport,
      direction,
      downloadDurationSeconds: Number(downloadDuration),
      uploadDurationSeconds: Number(uploadDuration),
      warmupSeconds: Number(warmup),
      streams: Number(streams),
      reportingIntervalMs: Number(reportingInterval),
      ipVersion,
      interfaceName: interfaceName.trim() || null,
      connectionTimeoutMs: Number(connectionTimeout),
    }),
    [
      provider,
      serverSelection,
      serverId,
      portExpression,
      customHost,
      customPorts,
      transport,
      direction,
      downloadDuration,
      uploadDuration,
      warmup,
      streams,
      reportingInterval,
      ipVersion,
      interfaceName,
      connectionTimeout,
    ],
  )
  const previewBody = initialized ? overrides : {}
  const preview = useQuery({
    queryKey: ['speedtest-preview', sourceId, previewBody],
    queryFn: () =>
      api.post<SpeedtestPreviewDTO>(`/machines/${sourceId}/speedtests/preview`, previewBody),
    enabled: open && Boolean(sourceId),
    retry: false,
  })

  useEffect(() => {
    if (!open || initialized || !preview.data) return
    const effective = preview.data.settings
    setProvider(
      preview.data.provider === 'custom'
        ? 'custom'
        : preview.data.provider === 'internal-http'
          ? 'internal-http'
          : 'external-iperf3',
    )
    setServerSelection(effective.serverSelection)
    setServerId(effective.preferredServerId ?? '')
    setTransport(effective.transport)
    setDirection(effective.direction)
    setDownloadDuration(String(effective.downloadDurationSeconds))
    setUploadDuration(String(effective.uploadDurationSeconds))
    setWarmup(String(effective.warmupSeconds))
    setStreams(String(effective.streams))
    setReportingInterval(String(effective.reportingIntervalMs))
    setIpVersion(effective.ipVersion)
    setInterfaceName(effective.interfaceName ?? '')
    setConnectionTimeout(String(effective.connectionTimeoutMs))
    setInitialized(true)
  }, [open, initialized, preview.data])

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

  const source = machines.find((candidate) => candidate.id === sourceId)
  const sourceReason = source ? sourceUnavailableReason(source) : 'machine list is loading'
  const sourceActive = sourceHistory.data?.some((test) => ACTIVE_STATUSES.has(test.status)) ?? false
  const parsedPorts = portExpression.trim()
    ? parsePortExpression(portExpression, preview.data?.settings.maxExpandedPorts ?? 128)
    : null
  const customParsed = parsePortExpression(
    customPorts,
    preview.data?.settings.maxExpandedPorts ?? 128,
  )
  const numericLimitsError = (() => {
    if (!preview.data) return null
    const limits = preview.data.settings
    const values = [
      ['Download duration', Number(downloadDuration), 1, limits.maxDurationSeconds],
      ['Upload duration', Number(uploadDuration), 1, limits.maxDurationSeconds],
      ['Warm-up', Number(warmup), 0, 60],
      ['Streams', Number(streams), 1, limits.maxStreams],
      ['Reporting interval', Number(reportingInterval), 100, 5000],
      ['Connection timeout', Number(connectionTimeout), 500, 30000],
    ] as const
    for (const [label, value, minimum, maximum] of values) {
      if (!Number.isInteger(value) || value < minimum || value > maximum) {
        return `${label} must be a whole number between ${minimum} and ${maximum}`
      }
    }
    if (Number(warmup) > Math.min(Number(downloadDuration), Number(uploadDuration)) - 1) {
      return 'Warm-up must be shorter than the shortest measured direction'
    }
    return null
  })()
  const validationError =
    numericLimitsError ??
    (provider === 'custom' && !customHost.trim()
      ? 'Enter a custom hostname or IP address'
      : provider === 'custom' && !customParsed.valid
        ? (customParsed.error ?? 'Invalid custom ports')
        : parsedPorts && !parsedPorts.valid
          ? (parsedPorts.error ?? 'Invalid port expression')
          : provider === 'external-iperf3' && serverSelection === 'manual' && !serverId
            ? 'Select a server or use automatic selection'
            : preview.error
              ? preview.error.message
              : preview.data?.reason && !preview.data.canStart
                ? preview.data.reason
                : sourceReason
                  ? `${source?.displayName ?? 'The selected machine'} cannot run a speedtest: ${sourceReason}`
                  : sourceActive
                    ? 'A speedtest is already running on the selected machine'
                    : null)
  const needsConfirmation = Boolean(preview.data?.highBandwidth)
  const canSubmit =
    initialized &&
    !validationError &&
    !sourceActive &&
    Boolean(source) &&
    !sourceReason &&
    preview.data?.canStart !== false &&
    (!needsConfirmation || confirmHighBandwidth)

  const start = useMutation({
    mutationFn: () => {
      if (!source) throw new Error('Invalid speedtest configuration')
      return api.post<SpeedtestDTO>(`/machines/${source.id}/speedtests`, {
        ...overrides,
        confirmHighBandwidth,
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

  const selectedCandidate =
    preview.data?.candidates.find((candidate) => candidate.serverId === serverId) ??
    preview.data?.candidates[0]
  const targetSummary =
    provider === 'internal-http'
      ? 'Monitoring server (internal HTTP)'
      : provider === 'custom'
        ? `Custom server · ${customHost || '—'} · ${customParsed.valid ? `${customParsed.count} port(s)` : 'invalid ports'}`
        : serverSelection === 'manual'
          ? selectedCandidate
            ? `${selectedCandidate.name} · ${selectedCandidate.host} · ${selectedCandidate.ports.length} port(s)`
            : 'Manual server not selected'
          : `${serverSelection === 'automatic' ? 'Automatic' : serverSelection.replaceAll('-', ' ')} selection · ${preview.data?.candidates.length ?? 0} eligible server(s)`

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[90vh] max-w-2xl overflow-y-auto"
        data-testid="speedtest-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ServerIcon className="size-4" /> Run speedtest
          </DialogTitle>
          <DialogDescription>
            Confirm the source machine, provider and effective settings. The agent selects the
            server and port locally and streams connection attempts back to this dialog.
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
            <span className="font-medium">{targetSummary}</span>
          </div>
          <div>
            <span className="text-muted-foreground">Effective:</span>{' '}
            {provider === 'internal-http'
              ? 'internal HTTP transfer'
              : `${transport.toUpperCase()} · ${direction} · ${downloadDuration}/${uploadDuration}s · ${streams} streams · ${ipVersion === 'auto' ? 'auto IP' : `IPv${ipVersion}`}`}
          </div>
          <div data-testid="speedtest-estimate">
            <span className="text-muted-foreground">Estimated traffic:</span>{' '}
            <span className={needsConfirmation ? 'font-medium text-amber-600' : 'font-medium'}>
              {preview.data ? formatBytes(preview.data.estimatedTrafficBytes) : '—'}
            </span>
            {preview.data
              ? ` (${formatSpeedtestCapacity(Math.round(preview.data.estimatedMbps))} ceiling)`
              : ''}
          </div>
        </div>

        <p className="text-[10px] text-muted-foreground">
          External servers are shared infrastructure and may rate-limit repeated runs. The source
          agent needs the <code className="rounded bg-black/10 px-1">iperf3</code> binary installed.
          UDP requires a configured bitrate and never runs at maximum bandwidth.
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
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="speedtest-provider">Provider</Label>
                  <Select
                    value={provider}
                    onValueChange={(value) =>
                      setProvider(value as 'external-iperf3' | 'internal-http' | 'custom')
                    }
                  >
                    <SelectTrigger
                      id="speedtest-provider"
                      data-testid="speedtest-provider"
                      className="w-full"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="external-iperf3">External iPerf3 registry</SelectItem>
                      <SelectItem value="internal-http">Internal HTTP (alternative)</SelectItem>
                      <SelectItem value="custom">Custom iPerf3 target</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="speedtest-source">Source machine</Label>
                  <Select value={sourceId} onValueChange={setSourceId}>
                    <SelectTrigger
                      id="speedtest-source"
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
                            {candidate.displayName} · {candidate.status}
                            {reason ? ` · ${reason}` : ''}
                          </SelectItem>
                        )
                      })}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {provider === 'external-iperf3' ? (
                <>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label>Server selection</Label>
                      <Select
                        value={serverSelection}
                        onValueChange={(value) =>
                          setServerSelection(value as SpeedtestSettingsDTO['serverSelection'])
                        }
                      >
                        <SelectTrigger data-testid="speedtest-server-selection" className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {SPEEDTEST_SERVER_SELECTION_STRATEGIES.map((strategy) => (
                            <SelectItem key={strategy} value={strategy}>
                              {strategy === 'automatic'
                                ? 'Automatic (balanced, recommended)'
                                : strategy.replaceAll('-', ' ')}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label>Server</Label>
                      <Select
                        value={serverId || 'none'}
                        onValueChange={(value) => setServerId(value === 'none' ? '' : value)}
                        disabled={serverSelection !== 'manual'}
                      >
                        <SelectTrigger data-testid="speedtest-server" className="w-full">
                          <SelectValue placeholder="Automatic" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">Automatic</SelectItem>
                          {(servers.data ?? []).map((server) => (
                            <SelectItem
                              key={server.id}
                              value={server.id}
                              disabled={!server.enabled}
                              textValue={server.name}
                            >
                              {server.name} · {server.host} ·{' '}
                              {formatSpeedtestCapacity(server.capacityMbps)}
                              {server.enabled ? '' : ' · disabled'}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="speedtest-ports">Port override (optional)</Label>
                    <Input
                      id="speedtest-ports"
                      data-testid="speedtest-port"
                      placeholder="For example 5202,5207,5204-5209"
                      value={portExpression}
                      onChange={(event) => setPortExpression(event.target.value)}
                    />
                    <p className="text-[10px] text-muted-foreground">
                      {parsedPorts
                        ? parsedPorts.valid
                          ? `${parsedPorts.count} valid ports, deduplicated automatically`
                          : parsedPorts.error
                        : 'Leave blank to use every port published by the selected server.'}
                    </p>
                  </div>
                </>
              ) : null}

              {provider === 'custom' ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="speedtest-custom-host">Custom hostname / IP</Label>
                    <Input
                      id="speedtest-custom-host"
                      value={customHost}
                      placeholder="speed.example.net"
                      onChange={(event) => setCustomHost(event.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="speedtest-custom-ports">Ports</Label>
                    <Input
                      id="speedtest-custom-ports"
                      value={customPorts}
                      onChange={(event) => setCustomPorts(event.target.value)}
                    />
                    <p className="text-[10px] text-muted-foreground">
                      {customParsed.valid
                        ? `${customParsed.count} valid ports`
                        : customParsed.error}
                    </p>
                  </div>
                </div>
              ) : null}

              {provider === 'internal-http' ? (
                <p className="rounded-md border border-border/60 bg-muted/20 px-2 py-1.5 text-[11px] text-muted-foreground">
                  Internal HTTP measures the agent ↔ monitoring server path with the configured
                  download/upload caps. It remains available for compatibility and does not use the
                  external registry.
                </p>
              ) : null}

              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                <div className="space-y-1">
                  <Label>Transport</Label>
                  <Select
                    value={transport}
                    onValueChange={(value) => setTransport(value as 'tcp' | 'udp')}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {SPEEDTEST_TRANSPORTS.map((value) => (
                        <SelectItem key={value} value={value}>
                          {value.toUpperCase()}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label>Direction</Label>
                  <Select
                    value={direction}
                    onValueChange={(value) => setDirection(value as 'both' | 'download' | 'upload')}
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
                </div>
                <div className="space-y-1">
                  <Label>IP version</Label>
                  <Select
                    value={ipVersion}
                    onValueChange={(value) => setIpVersion(value as 'auto' | '4' | '6')}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {SPEEDTEST_IP_VERSIONS.map((value) => (
                        <SelectItem key={value} value={value}>
                          {value === 'auto' ? 'Automatic' : `IPv${value}`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <NumberInput
                  label="Download seconds"
                  testId="speedtest-download-duration"
                  value={downloadDuration}
                  onChange={setDownloadDuration}
                />
                <NumberInput
                  label="Upload seconds"
                  testId="speedtest-upload-duration"
                  value={uploadDuration}
                  onChange={setUploadDuration}
                />
                <NumberInput label="Warm-up seconds" value={warmup} onChange={setWarmup} />
                <NumberInput label="Streams" value={streams} onChange={setStreams} />
                <NumberInput
                  label="Reporting interval (ms)"
                  value={reportingInterval}
                  onChange={setReportingInterval}
                />
                <NumberInput
                  label="Connection timeout (ms)"
                  value={connectionTimeout}
                  onChange={setConnectionTimeout}
                />
                <div className="space-y-1">
                  <Label htmlFor="speedtest-interface">Network interface</Label>
                  <Input
                    id="speedtest-interface"
                    value={interfaceName}
                    placeholder="auto"
                    onChange={(event) => setInterfaceName(event.target.value)}
                  />
                </div>
              </div>

              {transport === 'udp' ? (
                <p className="text-[10px] text-amber-600 dark:text-amber-400">
                  UDP is rate-limited by the global maximum aggregate bitrate; it never runs at line
                  rate. The server must support UDP.
                </p>
              ) : null}
            </div>
          ) : null}
        </div>

        {preview.data && preview.data.candidates.length > 0 && provider === 'external-iperf3' ? (
          <div className="rounded-md border border-border/60 p-2 text-[10px]">
            <div className="mb-1 font-medium text-muted-foreground">Eligible candidates</div>
            <div className="space-y-0.5">
              {preview.data.candidates.map((candidate, index) => (
                <div key={candidate.serverId} className="flex justify-between font-mono">
                  <span>
                    {index + 1}. {candidate.name} · {candidate.host}
                  </span>
                  <span>{candidate.ports.length} ports</span>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {needsConfirmation ? (
          <label className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 px-2 py-1.5 text-[11px]">
            <input
              type="checkbox"
              data-testid="speedtest-confirm-high-bandwidth"
              checked={confirmHighBandwidth}
              onChange={(event) => setConfirmHighBandwidth(event.target.checked)}
            />
            <span>
              This test may transfer{' '}
              {preview.data ? formatBytes(preview.data.estimatedTrafficBytes) : 'a large amount'} of
              traffic. Confirm that this high-bandwidth test is intentional.
            </span>
          </label>
        ) : null}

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

function NumberInput({
  label,
  value,
  testId,
  onChange,
}: {
  label: string
  value: string
  testId?: string
  onChange: (value: string) => void
}) {
  return (
    <div className="space-y-1">
      <Label className="text-[11px]">{label}</Label>
      <Input
        type="number"
        data-testid={testId}
        className="h-8 text-xs"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  )
}

function MachineDefaultsDialog({
  open,
  machine,
  onOpenChange,
}: {
  open: boolean
  machine: MachineDetail
  onOpenChange: (open: boolean) => void
}) {
  const queryClient = useQueryClient()
  const settingsQuery = useQuery({
    queryKey: queryKeys.settings,
    queryFn: () => api.get<{ speedtest: SpeedtestSettingsDTO }>('/settings'),
    enabled: open,
  })
  const defaults = useQuery({
    queryKey: ['speedtest-machine-defaults', machine.id],
    queryFn: () =>
      api.get<SpeedtestMachineDefaultsDTO>(`/machines/${machine.id}/speedtest-defaults`),
    enabled: open,
  })
  const servers = useQuery({
    queryKey: ['speedtest-servers'],
    queryFn: () => api.get<SpeedtestServerDTO[]>('/speedtest/servers'),
    enabled: open,
  })
  const [overrides, setOverrides] = useState<Partial<SpeedtestSettingsDTO>>({})
  useEffect(() => {
    if (open) setOverrides(defaults.data?.overrides ?? {})
  }, [open, defaults.data])
  const save = useMutation({
    mutationFn: () =>
      api.patch<SpeedtestMachineDefaultsDTO>(
        `/machines/${machine.id}/speedtest-defaults`,
        overrides,
      ),
    onSuccess: () => {
      toast.success('Machine speedtest defaults saved')
      void queryClient.invalidateQueries({
        queryKey: ['speedtest-machine-defaults', machine.id],
      })
      onOpenChange(false)
    },
    onError: (error) => toast.error(error.message),
  })
  const global = settingsQuery.data?.speedtest
  const set = <K extends keyof SpeedtestSettingsDTO>(
    key: K,
    value: SpeedtestSettingsDTO[K] | undefined,
  ) =>
    setOverrides((current) => {
      const next = { ...current }
      if (value === undefined) delete next[key]
      else next[key] = value
      return next
    })
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Speedtest defaults · {machine.displayName}</DialogTitle>
          <DialogDescription>
            Leave a field blank to inherit the global setting. Per-test overrides still win.
          </DialogDescription>
        </DialogHeader>
        {defaults.isLoading || settingsQuery.isLoading ? (
          <p className="text-xs text-muted-foreground">Loading…</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label className="text-[11px]">Provider</Label>
              <Select
                value={overrides.provider ?? 'inherit'}
                onValueChange={(value) =>
                  set(
                    'provider',
                    value === 'inherit' ? undefined : (value as SpeedtestSettingsDTO['provider']),
                  )
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="inherit">Inherit ({global?.provider})</SelectItem>
                  <SelectItem value="external-iperf3">External iPerf3</SelectItem>
                  <SelectItem value="internal-http">Internal HTTP</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">Transport</Label>
              <Select
                value={overrides.transport ?? 'inherit'}
                onValueChange={(value) =>
                  set('transport', value === 'inherit' ? undefined : (value as 'tcp' | 'udp'))
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="inherit">Inherit ({global?.transport})</SelectItem>
                  <SelectItem value="tcp">TCP</SelectItem>
                  <SelectItem value="udp">UDP</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">Server selection</Label>
              <Select
                value={overrides.serverSelection ?? 'inherit'}
                onValueChange={(value) =>
                  set(
                    'serverSelection',
                    value === 'inherit'
                      ? undefined
                      : (value as SpeedtestSettingsDTO['serverSelection']),
                  )
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="inherit">Inherit ({global?.serverSelection})</SelectItem>
                  {SPEEDTEST_SERVER_SELECTION_STRATEGIES.map((strategy) => (
                    <SelectItem key={strategy} value={strategy}>
                      {strategy.replaceAll('-', ' ')}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">Preferred server</Label>
              <Select
                value={overrides.preferredServerId ?? 'inherit'}
                onValueChange={(value) =>
                  set('preferredServerId', value === 'inherit' ? undefined : value)
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="inherit">
                    Inherit ({global?.preferredServerId ?? 'automatic'})
                  </SelectItem>
                  {(servers.data ?? []).map((server) => (
                    <SelectItem key={server.id} value={server.id}>
                      {server.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">IP version</Label>
              <Select
                value={overrides.ipVersion ?? 'inherit'}
                onValueChange={(value) =>
                  set('ipVersion', value === 'inherit' ? undefined : (value as 'auto' | '4' | '6'))
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="inherit">Inherit ({global?.ipVersion})</SelectItem>
                  <SelectItem value="auto">Automatic</SelectItem>
                  <SelectItem value="4">IPv4</SelectItem>
                  <SelectItem value="6">IPv6</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">Network interface</Label>
              <Input
                value={overrides.interfaceName ?? ''}
                placeholder={`inherit (${global?.interfaceName ?? 'auto'})`}
                onChange={(event) => set('interfaceName', event.target.value || undefined)}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">Streams</Label>
              <Input
                type="number"
                value={overrides.streams ?? ''}
                placeholder={`inherit (${global?.streams})`}
                onChange={(event) =>
                  set('streams', event.target.value === '' ? undefined : Number(event.target.value))
                }
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">Download duration (s)</Label>
              <Input
                type="number"
                value={overrides.downloadDurationSeconds ?? ''}
                placeholder={`inherit (${global?.downloadDurationSeconds})`}
                onChange={(event) =>
                  set(
                    'downloadDurationSeconds',
                    event.target.value === '' ? undefined : Number(event.target.value),
                  )
                }
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">Upload duration (s)</Label>
              <Input
                type="number"
                value={overrides.uploadDurationSeconds ?? ''}
                placeholder={`inherit (${global?.uploadDurationSeconds})`}
                onChange={(event) =>
                  set(
                    'uploadDurationSeconds',
                    event.target.value === '' ? undefined : Number(event.target.value),
                  )
                }
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">Warm-up (s)</Label>
              <Input
                type="number"
                value={overrides.warmupSeconds ?? ''}
                placeholder={`inherit (${global?.warmupSeconds})`}
                onChange={(event) =>
                  set(
                    'warmupSeconds',
                    event.target.value === '' ? undefined : Number(event.target.value),
                  )
                }
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">Max aggregate bitrate (Mbps)</Label>
              <Input
                type="number"
                value={overrides.maxAggregateBitrateMbps ?? ''}
                placeholder="inherit"
                onChange={(event) =>
                  set(
                    'maxAggregateBitrateMbps',
                    event.target.value === '' ? undefined : Number(event.target.value),
                  )
                }
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">Max estimated traffic (GiB)</Label>
              <Input
                type="number"
                value={
                  overrides.maxEstimatedTrafficBytes
                    ? Number((overrides.maxEstimatedTrafficBytes / 1024 ** 3).toFixed(2))
                    : ''
                }
                placeholder="inherit"
                onChange={(event) =>
                  set(
                    'maxEstimatedTrafficBytes',
                    event.target.value === ''
                      ? undefined
                      : Math.round(Number(event.target.value) * 1024 ** 3),
                  )
                }
              />
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button size="sm" disabled={save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? 'Saving…' : 'Save defaults'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function SpeedtestDetailsDialog({
  test,
  machineName,
  onOpenChange,
}: {
  test: SpeedtestDTO | null
  machineName: string
  onOpenChange: (open: boolean) => void
}) {
  if (!test) return null
  const snapshot = test.configSnapshot
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Speedtest details</DialogTitle>
          <DialogDescription>
            {machineName} · {formatDate(test.createdAt)} · snapshot taken at test start
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-2 text-xs sm:grid-cols-2">
          <Detail label="Status" value={test.status} />
          <Detail label="Error code" value={test.errorCode ?? '—'} />
          <Detail label="Provider / transport" value={`${test.provider} / ${test.transport}`} />
          <Detail label="Server" value={serverLabel(test)} />
          <Detail
            label="Host / resolved IP"
            value={`${test.targetHost || '—'} / ${test.resolvedIp ?? '—'}`}
          />
          <Detail
            label="Download / upload port"
            value={`${test.downloadPort ?? '—'} / ${test.uploadPort ?? '—'}`}
          />
          <Detail
            label="Requested / effective streams"
            value={`${test.requestedStreams ?? '—'} / ${test.effectiveStreams ?? '—'}`}
          />
          <Detail
            label="Requested duration (down/up)"
            value={`${test.downloadDurationSeconds ?? test.durationSeconds}s / ${test.uploadDurationSeconds ?? test.durationSeconds}s`}
          />
          <Detail
            label="Actual duration (down/up)"
            value={`${test.actualDownloadDurationMs ? `${(test.actualDownloadDurationMs / 1000).toFixed(1)}s` : '—'} / ${test.actualUploadDurationMs ? `${(test.actualUploadDurationMs / 1000).toFixed(1)}s` : '—'}`}
          />
          <Detail label="Port strategy" value={test.portStrategy ?? '—'} />
          <Detail
            label="Selection time"
            value={test.selectionMs !== null ? `${test.selectionMs} ms` : '—'}
          />
          <Detail label="Bytes transferred" value={formatBytes(test.bytesTransferred)} />
          <Detail
            label="Estimated traffic"
            value={test.estimatedTrafficBytes ? formatBytes(test.estimatedTrafficBytes) : '—'}
          />
        </div>
        {snapshot ? (
          <div className="rounded-md border p-2 text-[10px]">
            <div className="mb-1 font-medium text-muted-foreground">
              Effective settings snapshot
            </div>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap font-mono">
              {JSON.stringify(snapshot, null, 2)}
            </pre>
          </div>
        ) : null}
        <AttemptLog attempts={test.attempts} fallbacks={test.serverFallbacks} active={test.live} />
        {test.error ? <p className="text-xs text-destructive">{test.error}</p> : null}
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border/60 px-2 py-1.5">
      <div className="text-[9px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="mt-0.5 font-medium break-words">{value}</div>
    </div>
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
  if (phase === 'selecting') return 'var(--chart-5)'
  return 'var(--chart-2)'
}
