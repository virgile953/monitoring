export interface BackoffOptions {
  baseMs?: number
  maxMs?: number
  jitter?: number
}

/** Exponential backoff with symmetric jitter, capped. Never returns a negative delay. */
export function backoffDelay(attempt: number, options: BackoffOptions = {}): number {
  const { baseMs = 1_000, maxMs = 60_000, jitter = 0.3 } = options
  const exponent = Math.min(Math.max(attempt, 0), 20)
  const raw = Math.min(maxMs, baseMs * 2 ** exponent)
  const factor = 1 + (Math.random() * 2 - 1) * jitter
  return Math.min(maxMs, Math.max(250, Math.round(raw * factor)))
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new Error('aborted'))
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error('aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
