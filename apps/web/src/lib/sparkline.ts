export const SPARKLINE_WINDOW_MS = 5 * 60_000

export interface SparklinePoint {
  t: number
  cpu: number | null
  memory: number | null
  netRx: number | null
  netTx: number | null
}

/**
 * Merge persisted and live samples by timestamp, keeping the full recent chart window rather
 * than a fixed number of points. A fixed count shortens sparklines when collection frequency is
 * increased.
 */
export function mergeSparklinePoints(
  persisted: readonly SparklinePoint[] | undefined,
  live: readonly SparklinePoint[] | undefined,
  windowMs = SPARKLINE_WINDOW_MS,
): SparklinePoint[] {
  const byTime = new Map<number, SparklinePoint>()
  for (const point of persisted ?? []) byTime.set(point.t, point)
  for (const point of live ?? []) byTime.set(point.t, point)
  const points = [...byTime.values()].sort((a, b) => a.t - b.t)
  if (points.length === 0) return []
  const latest = points[points.length - 1]?.t ?? 0
  const cutoff = latest - windowMs
  return points.filter((point) => point.t >= cutoff)
}
