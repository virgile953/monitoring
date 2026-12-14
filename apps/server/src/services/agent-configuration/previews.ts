export const PREVIEW_TTL_MS = 15 * 60_000

export interface PreviewScope {
  kind: 'global' | 'profile' | 'machine' | 'bulk'
  machineId?: string
  profileId?: string | null
  machineIds?: string[]
}

export interface PreviewVerificationExpectation {
  machineId?: string
  profileId?: string | null
  machineIds?: string[]
}

export type PreviewVerdict = 'valid' | 'missing' | 'expired' | 'scope_mismatch'

interface PreviewEntry {
  scope: PreviewScope
  generatedAt: number
  expiresAt: number
}

function sameStringSet(left: readonly string[] | undefined, right: readonly string[] | undefined) {
  if (!left || !right) return left === right
  if (left.length !== right.length) return false
  const set = new Set(left)
  for (const item of right) if (!set.has(item)) return false
  return true
}

/**
 * Short-lived, in-memory registry of server-issued preview fingerprints.
 * Fingerprints already bind the complete planning state; this registry adds a
 * server-verifiable issuance time and expiry without trusting client-supplied
 * timestamps or adding a persistence table. After a server restart previews
 * are intentionally invalid and must be regenerated before applying.
 */
export class PreviewRegistry {
  private readonly entries = new Map<string, PreviewEntry>()
  now: () => number = () => Date.now()

  constructor(private readonly maxEntries = 5_000) {}

  issue(fingerprint: string, scope: PreviewScope): { generatedAt: number; expiresAt: number } {
    const generatedAt = this.now()
    this.prune(generatedAt)
    const expiresAt = generatedAt + PREVIEW_TTL_MS
    this.entries.delete(fingerprint)
    this.entries.set(fingerprint, { scope, generatedAt, expiresAt })
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
    return { generatedAt, expiresAt }
  }

  verify(
    fingerprint: string,
    expected: PreviewVerificationExpectation = {},
  ): { verdict: PreviewVerdict; expiresAt?: number } {
    const entry = this.entries.get(fingerprint)
    if (!entry) return { verdict: 'missing' }
    const now = this.now()
    if (now > entry.expiresAt) {
      this.entries.delete(fingerprint)
      return { verdict: 'expired' }
    }
    if (expected.machineId !== undefined && entry.scope.machineId !== expected.machineId) {
      return { verdict: 'scope_mismatch' }
    }
    if (expected.profileId !== undefined && entry.scope.profileId !== expected.profileId) {
      return { verdict: 'scope_mismatch' }
    }
    if (
      expected.machineIds !== undefined &&
      !sameStringSet(entry.scope.machineIds, expected.machineIds)
    ) {
      return { verdict: 'scope_mismatch' }
    }
    return { verdict: 'valid', expiresAt: entry.expiresAt }
  }

  clear(): void {
    this.entries.clear()
  }

  get size(): number {
    return this.entries.size
  }

  private prune(now: number): void {
    for (const [fingerprint, entry] of this.entries) {
      if (now > entry.expiresAt) this.entries.delete(fingerprint)
    }
  }
}
