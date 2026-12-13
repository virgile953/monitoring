import { describe, expect, test } from 'bun:test'
import type { SpeedtestPoint } from '@monitoring/protocol'
import {
  buildSpeedtestChartSeries,
  speedtestChartDomain,
} from '../apps/web/src/lib/speedtest-chart.ts'

function point(t: number, mbps: number, phase: SpeedtestPoint['phase']): SpeedtestPoint {
  return { t, mbps, phase }
}

describe('speedtest chart series', () => {
  test('overlays download and upload on independent phase-relative timelines', () => {
    const series = buildSpeedtestChartSeries([
      point(1_000, 10, 'latency'),
      point(10_500, 80, 'download'),
      point(11_000, 120, 'download'),
      point(20_000, 40, 'upload'),
      point(21_000, 60, 'upload'),
    ])

    expect(series.map((item) => item.phase)).toEqual(['download', 'upload'])
    const download = series.find((item) => item.phase === 'download')
    const upload = series.find((item) => item.phase === 'upload')
    expect(download?.label).toBe('Download')
    expect(upload?.label).toBe('Upload')
    expect(download?.rows).toEqual([
      { elapsedMs: 0, mbps: 0 },
      { elapsedMs: 1, mbps: 80 },
      { elapsedMs: 500, mbps: 120 },
    ])
    expect(upload?.rows).toEqual([
      { elapsedMs: 0, mbps: 0 },
      { elapsedMs: 1, mbps: 40 },
      { elapsedMs: 1_000, mbps: 60 },
    ])
  })

  test('starts every phase at zero even when the first sample is the phase origin', () => {
    const series = buildSpeedtestChartSeries([
      point(5_000, 25, 'download'),
      point(5_500, 50, 'download'),
      point(9_000, 15, 'upload'),
    ])

    expect(series[0]?.rows).toEqual([
      { elapsedMs: 0, mbps: 0 },
      { elapsedMs: 1, mbps: 25 },
      { elapsedMs: 500, mbps: 50 },
    ])
    expect(series[1]?.rows).toEqual([
      { elapsedMs: 0, mbps: 0 },
      { elapsedMs: 1, mbps: 15 },
    ])
  })

  test('keeps the phase origin but skips zero-throughput samples', () => {
    const series = buildSpeedtestChartSeries([
      point(2_000, 0, 'download'),
      point(2_500, 75, 'download'),
    ])

    expect(series[0]?.rows).toEqual([
      { elapsedMs: 0, mbps: 0 },
      { elapsedMs: 500, mbps: 75 },
    ])
    expect(series[0]?.durationMs).toBe(500)
  })

  test('returns no series when only non-throughput phases exist', () => {
    expect(buildSpeedtestChartSeries([point(500, 12, 'latency')])).toEqual([])
    expect(buildSpeedtestChartSeries([])).toEqual([])
  })

  test('pads the shared domain to whole seconds', () => {
    const series = buildSpeedtestChartSeries([
      point(1_000, 100, 'download'),
      point(2_200, 100, 'download'),
      point(3_000, 50, 'upload'),
      point(8_100, 50, 'upload'),
    ])
    expect(speedtestChartDomain(series)).toEqual([0, 6_000])
    expect(speedtestChartDomain([])).toEqual([0, 1_000])
  })
})
