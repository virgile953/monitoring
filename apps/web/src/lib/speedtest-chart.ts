import type { SpeedtestPoint } from '@monitoring/protocol'

export type SpeedtestChartPhase = 'download' | 'upload'

export interface SpeedtestChartRow {
  /** Elapsed milliseconds since the start of this phase. */
  elapsedMs: number
  mbps: number
}

export interface SpeedtestChartSeries {
  phase: SpeedtestChartPhase
  label: string
  /** Includes the synthetic zero sample that anchors each phase at x = 0. */
  rows: SpeedtestChartRow[]
  durationMs: number
}

const CHART_PHASES: SpeedtestChartPhase[] = ['download', 'upload']

function phaseLabel(phase: SpeedtestChartPhase): string {
  return phase === 'upload' ? 'Upload' : 'Download'
}

/**
 * Overlay download and upload on their own phase-relative timelines. Both
 * phases start at x = 0 with a synthetic zero sample so the line, the start
 * marker and the first real measurement belong to the same plotted curve.
 *
 * Latency/selection samples are not throughput measurements and are omitted.
 * Zero-throughput samples keep the phase origin but are not plotted, matching
 * the previous graph behavior.
 */
export function buildSpeedtestChartSeries(points: SpeedtestPoint[]): SpeedtestChartSeries[] {
  const series: SpeedtestChartSeries[] = []
  for (const phase of CHART_PHASES) {
    const phasePoints = points
      .filter((point) => point.phase === phase)
      .sort((left, right) => left.t - right.t)
    if (!phasePoints.length) continue
    const origin = phasePoints[0]?.t ?? 0
    const rows: SpeedtestChartRow[] = [{ elapsedMs: 0, mbps: 0 }]
    let previousElapsed = 0
    let samples = 0
    for (const point of phasePoints) {
      if (point.mbps <= 0) continue
      // Keep timestamps strictly increasing even if a sample lands exactly on
      // the phase origin or shares a millisecond with the previous one.
      const elapsedMs = Math.max(previousElapsed + 1, point.t - origin)
      rows.push({ elapsedMs, mbps: point.mbps })
      previousElapsed = elapsedMs
      samples += 1
    }
    if (!samples) continue
    series.push({
      phase,
      label: phaseLabel(phase),
      rows,
      durationMs: previousElapsed,
    })
  }
  return series
}

/**
 * Shared x-axis domain for the overlay, in milliseconds, padded to whole
 * seconds so the second-based axis ticks stay readable.
 */
export function speedtestChartDomain(series: SpeedtestChartSeries[]): [number, number] {
  const longest = series.reduce((maximum, item) => Math.max(maximum, item.durationMs), 0)
  return [0, Math.max(1_000, Math.ceil(longest / 1_000) * 1_000)]
}
