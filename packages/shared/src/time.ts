import { RESOLUTION_SECONDS, type Resolution } from './constants.ts'

export const MINUTE = 60_000
export const HOUR = 3_600_000
export const DAY = 86_400_000

export const TIME_RANGES = [
  { key: '5m', label: 'Last 5 minutes', ms: 5 * MINUTE },
  { key: '15m', label: 'Last 15 minutes', ms: 15 * MINUTE },
  { key: '1h', label: 'Last hour', ms: HOUR },
  { key: '6h', label: 'Last 6 hours', ms: 6 * HOUR },
  { key: '24h', label: 'Last 24 hours', ms: 24 * HOUR },
  { key: '7d', label: 'Last 7 days', ms: 7 * DAY },
  { key: '30d', label: 'Last 30 days', ms: 30 * DAY },
  { key: '1y', label: 'Last year', ms: 365 * DAY },
] as const

export type TimeRangeKey = (typeof TIME_RANGES)[number]['key']

export function resolutionForRange(rangeMs: number, pointBudget = 600): Resolution {
  const idealSeconds = rangeMs / 1000 / pointBudget
  if (idealSeconds <= 5) return '5s'
  if (idealSeconds <= 60) return '1m'
  if (idealSeconds <= 900) return '15m'
  if (idealSeconds <= 3600) return '1h'
  return '1d'
}

export function bucketStart(timestampMs: number, resolutionSeconds: number): number {
  const size = resolutionSeconds * 1000
  return Math.floor(timestampMs / size) * size
}

export function bucketStartIso(timestampMs: number, resolutionSeconds: number): string {
  return new Date(bucketStart(timestampMs, resolutionSeconds)).toISOString()
}

export function resolutionSeconds(resolution: Resolution): number {
  return RESOLUTION_SECONDS[resolution]
}

export function isTimeRangeKey(value: string): value is TimeRangeKey {
  return TIME_RANGES.some((range) => range.key === value)
}

export function rangeMs(key: TimeRangeKey): number {
  return TIME_RANGES.find((range) => range.key === key)?.ms ?? HOUR
}

export function splitIntervalAcrossBuckets(
  startMs: number,
  endMs: number,
  resolutionSeconds: number,
): Array<{ bucketStart: number; ratio: number }> {
  const size = resolutionSeconds * 1000
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return []
  const result: Array<{ bucketStart: number; ratio: number }> = []
  const total = endMs - startMs
  let cursor = startMs
  // Bound pathological gaps so a bad timestamp cannot allocate millions of buckets.
  const maxBuckets = 24 * 366
  let guard = 0
  while (cursor < endMs && guard < maxBuckets) {
    guard += 1
    const bucket = bucketStart(cursor, resolutionSeconds)
    const boundary = bucket + size
    const segmentEnd = Math.min(boundary, endMs)
    result.push({ bucketStart: bucket, ratio: (segmentEnd - cursor) / total })
    cursor = segmentEnd
  }
  return result
}
