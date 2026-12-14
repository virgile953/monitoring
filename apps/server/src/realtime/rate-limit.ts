export type RateWindow = {
  windowStart: number
  windowCount: number
}

export const RATE_WINDOW_MS = 10_000

/** Consumes one message slot and reports whether the sender is within the window budget. */
export function consumeRateLimit(
  window: RateWindow,
  now: number,
  limit: number,
  width = RATE_WINDOW_MS,
): boolean {
  if (now - window.windowStart > width) {
    window.windowStart = now
    window.windowCount = 0
  }
  window.windowCount += 1
  return window.windowCount <= limit
}

/** Parses a JSON text or binary websocket frame without throwing. */
export function parseJsonFrame(raw: string | Buffer): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8')) }
  } catch {
    return { ok: false }
  }
}
