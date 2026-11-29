export interface RateLimitRule {
  limit: number
  windowMs: number
}

interface Bucket {
  count: number
  resetAt: number
}

/** Small in-process fixed-window limiter. The application is single-process by design. */
export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>()
  private lastSweep = 0

  check(key: string, rule: RateLimitRule): { allowed: boolean; retryAfterSeconds: number } {
    const now = Date.now()
    this.sweep(now)
    const bucket = this.buckets.get(key)
    if (!bucket || bucket.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + rule.windowMs })
      return { allowed: true, retryAfterSeconds: 0 }
    }
    bucket.count += 1
    if (bucket.count > rule.limit) {
      return { allowed: false, retryAfterSeconds: Math.ceil((bucket.resetAt - now) / 1000) }
    }
    return { allowed: true, retryAfterSeconds: 0 }
  }

  reset(key: string): void {
    this.buckets.delete(key)
  }

  private sweep(now: number): void {
    if (now - this.lastSweep < 60_000) return
    this.lastSweep = now
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key)
    }
    if (this.buckets.size > 50_000) {
      // Pathological cardinality safety: drop the oldest half.
      const entries = [...this.buckets.entries()].sort((a, b) => a[1].resetAt - b[1].resetAt)
      for (const [key] of entries.slice(0, Math.floor(entries.length / 2))) this.buckets.delete(key)
    }
  }
}

export function clientIp(
  headers: Headers,
  remoteAddress: string | null,
  trustedProxies: string[],
): string {
  const remote = remoteAddress ?? 'unknown'
  if (!trustedProxies.includes(remote) && !trustedProxies.includes('*')) return remote
  const forwarded = headers.get('x-forwarded-for')
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim()
    if (first) return first
  }
  return headers.get('x-real-ip')?.trim() || remote
}
