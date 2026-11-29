import { defineChart, lineY } from '@tanstack/charts'
import { Chart } from '@tanstack/charts/react'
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
            x: 'x',
            y: (row) => row[item.key] as number | null | undefined,
            stroke: item.color,
            strokeWidth: 1.5,
            points: false,
          }),
        ),
        scales: {
          x: { scale: scaleUtc, nice: true },
          y: {
            scale: scaleLinear,
            nice: true,
            domain: yDomain,
            grid: guides,
            axis: guides ? { label: yLabel } : false,
          },
        },
        guides,
        tooltip: guides ? tooltip : false,
        margin: guides ? { top: 12, right: 12, bottom: 24, left: 40 } : 2,
      }),
    [chartData, series, yDomain, yLabel, guides],
  )

  return (
    <div className={cn('w-full', className)}>
      <Chart definition={definition} height={height} ariaLabel={ariaLabel} className="w-full" />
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
