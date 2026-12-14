import type { LivePoint } from './live-point.ts'

export const LIVE_BUFFER_LIMIT = 240

/**
 * Returns the next bounded live buffer. A repeated timestamp replaces the last
 * sample, an older sample is ignored, and the buffer never exceeds the limit.
 */
export function pushLivePoint(
  buffer: LivePoint[],
  point: LivePoint,
  limit = LIVE_BUFFER_LIMIT,
): LivePoint[] {
  const last = buffer[buffer.length - 1]
  if (last && point.t === last.t) return [...buffer.slice(0, -1), point]
  if (last && point.t < last.t) return buffer
  const next = buffer.length >= limit ? buffer.slice(buffer.length - limit + 1) : buffer.slice()
  next.push(point)
  return next
}
