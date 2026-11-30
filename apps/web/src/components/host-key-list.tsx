import { ShieldCheckIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import type { ScannedHostKey } from '@/lib/api'
import { cn } from '@/lib/utils'

const KEY_INFO: Record<
  string,
  { label: string; description: string; rank: number; variant: 'success' | 'secondary' | 'outline' }
> = {
  'ssh-ed25519': {
    label: 'Ed25519',
    description:
      'Recommended. Modern, fast and compact; use this unless the server requires otherwise.',
    rank: 0,
    variant: 'success',
  },
  'ecdsa-sha2-nistp256': {
    label: 'ECDSA',
    description:
      'Alternative when Ed25519 is unavailable. Slightly larger and less broadly preferred.',
    rank: 1,
    variant: 'secondary',
  },
  'ssh-rsa': {
    label: 'RSA',
    description: 'Legacy compatibility option. Prefer Ed25519 when the server offers it.',
    rank: 2,
    variant: 'outline',
  },
}

export interface HostKeyLike extends ScannedHostKey {
  status?: 'pending' | 'approved'
}

export function orderedHostKeys<T extends HostKeyLike>(keys: T[]): T[] {
  return [...keys].sort((left, right) => {
    const a = KEY_INFO[left.keyType]?.rank ?? 50
    const b = KEY_INFO[right.keyType]?.rank ?? 50
    return a - b
  })
}

export function hostKeyLabel(keyType: string): string {
  return KEY_INFO[keyType]?.label ?? keyType
}

export function HostKeyList({
  keys,
  approvedFingerprint,
  selectedKeyType,
  approving,
  onApprove,
  onSelect,
}: {
  keys: HostKeyLike[]
  approvedFingerprint?: string | null
  selectedKeyType?: string | null
  approving?: boolean
  onApprove: (key: HostKeyLike) => void
  onSelect?: (key: HostKeyLike) => void
}) {
  return (
    <div className="space-y-2 md:col-span-2">
      <div className="rounded-md border border-emerald-500/25 bg-emerald-500/5 p-2 text-[11px]">
        <span className="font-medium">Choose the Ed25519 key when available.</span> It is the
        recommended default. Compare its fingerprint with the host console before approving; the
        host offers several algorithms for the same identity.
      </div>
      {orderedHostKeys(keys).map((key) => {
        const info = KEY_INFO[key.keyType]
        const approved =
          key.status === 'approved' ||
          (!!approvedFingerprint && key.fingerprint === approvedFingerprint)
        const selected = selectedKeyType === key.keyType
        return (
          <div
            key={`${key.keyType}:${key.fingerprint}`}
            className={cn(
              'rounded-md border p-2',
              selected && 'border-emerald-500/50 bg-emerald-500/5',
            )}
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant={info?.variant ?? 'outline'}>{info?.label ?? key.keyType}</Badge>
              {info?.rank === 0 ? <Badge variant="success">recommended</Badge> : null}
              <span className="font-mono text-[9px] text-muted-foreground">{key.keyType}</span>
              <Badge variant={approved ? 'success' : 'warning'} className="ml-auto">
                {approved ? 'approved' : 'pending approval'}
              </Badge>
            </div>
            <p className="mt-1 text-[10px] text-muted-foreground">{info?.description}</p>
            <code className="mt-1 block break-all rounded bg-muted/40 px-2 py-1 font-mono text-[10px]">
              {key.fingerprint}
            </code>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {!approved ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={approving}
                  onClick={() => onApprove(key)}
                >
                  <ShieldCheckIcon /> Approve {info?.label ?? key.keyType}
                </Button>
              ) : null}
              {onSelect ? (
                <Button
                  size="sm"
                  variant={selected ? 'default' : 'ghost'}
                  disabled={!approved}
                  onClick={() => onSelect(key)}
                >
                  {selected ? 'Selected for job' : `Use ${info?.label ?? key.keyType} for job`}
                </Button>
              ) : null}
            </div>
          </div>
        )
      })}
    </div>
  )
}
