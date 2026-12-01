import { formatBytesPerSecond, formatNumber } from '@monitoring/shared'
import { defineChart, lineY } from '@tanstack/charts'
import { Chart } from '@tanstack/charts/react/tooltip'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { scaleUtc } from '@tanstack/charts/scales/time'
import { tooltip } from '@tanstack/charts/tooltip'
import { useMemo } from 'react'
import { cn } from '@/lib/utils'

export interface ChartSeries {
  key: string
  label: string
  color: string
  format?: (value: number) => string
}

export interface MetricChartProps {
  data: Array<Record<string, number | null>>
  series: ChartSeries[]
  height?: number
  yDomain?: [number, number]
  yLabel?: string
  className?: string
  ariaLabel: string
  guides?: boolean
}

export function MetricChart({
  data,
  series,
  height = 220,
  yDomain,
  yLabel,
  className,
  ariaLabel,
  guides = true,
}: MetricChartProps) {
  type ChartRow = { x: Date } & Record<string, number | Date | null>
  const chartData = useMemo<ChartRow[]>(
    () => data.map(({ t, ...rest }) => ({ ...rest, x: new Date(t ?? Date.now()) })),
    [data],
  )
  const definition = useMemo(
    () =>
      defineChart({
        marks: series.map((item) =>
          lineY(chartData, {
            id: item.key,
            x: 'x',
            y: (row) => row[item.key] as number | null | undefined,
            stroke: item.color,
            strokeWidth: 1.5,
            points: false,
          }),
        ),
        scales: {
          x: {
            scale: scaleUtc,
            nice: true,
            axis: guides ? { ticks: { format: createAxisTimeFormatter(chartData) } } : false,
          },
          y: {
            scale: yDomain ? scaleLinear().domain(yDomain) : scaleLinear,
            nice: true,
            grid: guides,
            axis: guides ? { label: yLabel } : false,
          },
        },
        guides,
        tooltip: guides
          ? {
              use: tooltip,
              className: 'monitoring-chart-tooltip',
              content: (points) => {
                const first = points[0]
                const value = first?.xValue
                return {
                  title:
                    value instanceof Date
                      ? formatChartTimestamp(value.getTime())
                      : value === undefined
                        ? undefined
                        : String(value),
                  rows: points.map((point) => {
                    const item = series.find((candidate) => candidate.key === point.markId)
                    const numeric = Number(point.yValue)
                    return {
                      label: item?.label ?? point.groupLabel,
                      value: Number.isFinite(numeric)
                        ? (item?.format?.(numeric) ?? formatChartValue(numeric, yLabel))
                        : '—',
                      color: point.color,
                    }
                  }),
                }
              },
            }
          : false,
        margin: guides ? { top: 12, right: 12, bottom: 24, left: 64 } : 2,
      }),
    [chartData, series, yDomain, yLabel, guides],
  )

  return (
    <div className={cn('w-full', className)}>
      <Chart
        definition={definition}
        height={height}
        ariaLabel={ariaLabel}
        className="w-full"
        renderTooltipBody={({ content, pinned }) => {
          if (typeof content === 'string') return content
          return (
            <div className="min-w-44 space-y-1.5 rounded-md border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
              {content.title ? (
                <div className="font-medium text-foreground">
                  {content.title}
                  {pinned ? <span className="text-muted-foreground"> · pinned</span> : null}
                </div>
              ) : null}
              <div className="space-y-0.5">
                {content.rows.map((row, index) => (
                  <div
                    key={`${row.label}-${index}`}
                    className="flex items-center gap-2 whitespace-nowrap"
                  >
                    <span
                      className="size-2 shrink-0 rounded-full"
                      style={{ backgroundColor: row.color }}
                    />
                    <span className="text-muted-foreground">{row.label}</span>
                    <span className="ml-auto font-mono font-medium tabular">{row.value}</span>
                  </div>
                ))}
              </div>
            </div>
          )
        }}
      />
      {guides && series.length > 1 ? (
        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
          {series.map((item) => (
            <span key={item.key} className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-full" style={{ backgroundColor: item.color }} />
              {item.label}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function formatChartTimestamp(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'medium',
  }).format(new Date(timestamp))
}

/**
 * TanStack's UTC scale formats ticks as UTC by default. Infrastructure views
 * should show the same local clock as the tooltip, so provide an explicit
 * locale-aware tick formatter based on the visible span.
 */
function createAxisTimeFormatter(rows: Array<{ x: Date }>): (value: Date) => string {
  const first = rows[0]?.x?.getTime()
  const last = rows[rows.length - 1]?.x?.getTime()
  const span = first && last ? Math.abs(last - first) : 0
  const options: Intl.DateTimeFormatOptions =
    span <= 2 * 86_400_000
      ? { hour: '2-digit', minute: '2-digit' }
      : span <= 14 * 86_400_000
        ? { month: 'short', day: 'numeric', hour: '2-digit' }
        : { month: 'short', day: 'numeric' }
  const formatter = new Intl.DateTimeFormat(undefined, options)
  return (value: Date) => formatter.format(value)
}

function formatChartValue(value: number, yLabel?: string): string {
  if (yLabel === 'Percent') return `${formatNumber(value, 2)}%`
  if (yLabel === 'Bytes/s') return formatBytesPerSecond(value)
  if (yLabel === '°C') return `${formatNumber(value, 1)} °C`
  if (yLabel === 'GiB') return `${formatNumber(value, 2)} GiB`
  return formatNumber(value, 2)
}

export function Sparkline({
  data,
  color,
  height = 36,
  label,
  max,
}: {
  data: Array<Record<string, number | null>>
  color: string
  height?: number
  label: string
  max?: number
}) {
  const series = useMemo(() => [{ key: 'value', label, color }], [color, label])
  return (
    <MetricChart
      data={data}
      series={series}
      height={height}
      guides={false}
      ariaLabel={`${label} sparkline`}
      yDomain={max ? [0, max] : [0, 100]}
    />
  )
}
