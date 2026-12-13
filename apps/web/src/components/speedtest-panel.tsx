import type { MachineDetail, SpeedtestDTO, SpeedtestPhase } from '@monitoring/protocol'
import { formatBytes, formatDate, formatRelativeTime } from '@monitoring/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ActivityIcon,
  DownloadIcon,
  GaugeIcon,
  PlayIcon,
  TimerIcon,
  UploadIcon,
  XIcon,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { EmptyState } from '@/components/page'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useLiveSpeedtest } from '@/hooks/use-live'
import { api, queryKeys } from '@/lib/api'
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

export function SpeedtestPanel({ machine, isAdmin }: { machine: MachineDetail; isAdmin: boolean }) {
  const queryClient = useQueryClient()
  const [selectedId, setSelectedId] = useState<string | null>(null)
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

  const start = useMutation({
    mutationFn: () => api.post<SpeedtestDTO>(`/machines/${machine.id}/speedtests`, {}),
    onSuccess: () => {
      setSelectedId(null)
      toast.success('Speedtest started')
      void queryClient.invalidateQueries({ queryKey: queryKeys.speedtests(machine.id) })
    },
    onError: (error) => toast.error(error.message),
  })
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
                Manual per-machine test executed by the agent. Measures the agent → monitoring
                server path, not general internet bandwidth.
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
                disabled={!canRun || start.isPending}
                title={runReason ?? 'Start a speedtest on this machine'}
                onClick={() => start.mutate()}
              >
                <PlayIcon /> {start.isPending ? 'Starting…' : 'Run speedtest'}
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
              {displayed.error}
            </div>
          ) : null}

          <div className="mt-2 space-y-0.5 text-[10px] text-muted-foreground">
            <div>
              <span className="font-medium text-foreground">Target:</span>{' '}
              {displayed?.target ?? 'Monitoring server (agent ↔ server path)'}
            </div>
            <div>
              Caps: {formatBytes(displayed?.limits.maxDownloadBytes ?? 64 * 1024 * 1024)} down ·{' '}
              {formatBytes(displayed?.limits.maxUploadBytes ?? 8 * 1024 * 1024)} up ·{' '}
              {Math.round((displayed?.limits.downloadDurationMs ?? 6000) / 1000)}s /{' '}
              {Math.round((displayed?.limits.uploadDurationMs ?? 5000) / 1000)}s windows. Faster
              links may be capped by these safety limits.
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
                      <td
                        className="max-w-56 truncate px-3 py-1.5 text-[10px] text-muted-foreground"
                        title={test.target}
                      >
                        {test.target}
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
  return 'var(--chart-2)'
}
