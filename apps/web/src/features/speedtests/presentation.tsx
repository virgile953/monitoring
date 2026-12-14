import type {
  SpeedtestAttempt,
  SpeedtestDTO,
  SpeedtestServerFallbackEvent,
} from '@monitoring/protocol'
import { ChevronDownIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { MetricChart } from '@/components/charts/metric-chart'
import { useChartPreferences } from '@/hooks/use-chart-preferences'
import { speedtestSmoothingEnabled } from '@/lib/chart-preferences'
import { buildSpeedtestChartSeries, speedtestChartDomain } from '@/lib/speedtest-chart'
import { cn } from '@/lib/utils'
import { phaseColor } from './format.ts'

export function AttemptLog({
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

export function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border/60 px-2 py-1.5">
      <div className="text-[9px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="mt-0.5 font-medium break-words">{value}</div>
    </div>
  )
}

export function Stat({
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

export function SpeedGauge({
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

export function SpeedChart({ points }: { points: SpeedtestDTO['points'] }) {
  const preferences = useChartPreferences()
  const series = useMemo(() => buildSpeedtestChartSeries(points), [points])
  const chartSeries = useMemo(
    () =>
      series.map((item) => ({
        key: item.phase,
        label: item.label,
        color: phaseColor(item.phase),
        points: true,
        format: (mbps: number) => `${mbps.toFixed(1)} Mbps`,
        data: item.rows.map((row) => ({ t: row.elapsedMs, [item.phase]: row.mbps })),
      })),
    [series],
  )
  const xDomain = useMemo(() => speedtestChartDomain(series), [series])
  if (!series.length) {
    return (
      <div
        data-testid="speedtest-chart"
        className="flex h-[140px] items-center justify-center rounded-md border border-dashed border-border/60 text-[10px] text-muted-foreground"
      >
        The live graph appears after the first measurements.
      </div>
    )
  }
  return (
    <div data-testid="speedtest-chart">
      <MetricChart
        series={chartSeries}
        height={140}
        xDomain={xDomain}
        xLabel="Phase elapsed (s)"
        yLabel="Mbps"
        ariaLabel="Speedtest download and upload by phase-relative elapsed time"
        smoothing={speedtestSmoothingEnabled(preferences)}
        smoothingStrength={preferences.strength}
        xTickFormat={(value) => {
          const seconds = value.getTime() / 1_000
          return Number.isInteger(seconds) ? `${seconds}s` : `${seconds.toFixed(1)}s`
        }}
        xTooltipFormat={(value) => `Elapsed ${(value.getTime() / 1_000).toFixed(1)}s`}
      />
    </div>
  )
}
