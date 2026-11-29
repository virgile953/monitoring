import type { MachineStatus } from '@monitoring/shared'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'

const statusStyles: Record<string, string> = {
  online: 'bg-emerald-500',
  degraded: 'bg-amber-500',
  unreachable: 'bg-orange-500',
  offline: 'bg-muted-foreground/50',
  maintenance: 'bg-sky-500',
  disabled: 'bg-muted-foreground/30',
  pending: 'bg-violet-500',
}

export function StatusDot({
  status,
  className,
}: {
  status: MachineStatus | string
  className?: string
}) {
  return (
    <span
      className={cn(
        'inline-block size-2 shrink-0 rounded-full',
        statusStyles[status] ?? 'bg-muted-foreground',
        className,
      )}
      aria-hidden
    />
  )
}

export function MachineStatusBadge({
  status,
  expectedOffline = false,
}: {
  status: MachineStatus | string
  expectedOffline?: boolean
}) {
  const variant =
    status === 'online'
      ? 'success'
      : status === 'degraded' || status === 'unreachable'
        ? 'warning'
        : status === 'offline' || status === 'disabled'
          ? 'outline'
          : 'secondary'
  return (
    <Badge variant={variant} className="gap-1.5 capitalize">
      <StatusDot status={status} />
      {status}
      {expectedOffline && status === 'offline' ? (
        <span className="opacity-70">· expected</span>
      ) : null}
    </Badge>
  )
}

export function SeverityBadge({ severity }: { severity: string }) {
  const variant =
    severity === 'critical' ? 'destructive' : severity === 'warning' ? 'warning' : 'secondary'
  return (
    <Badge variant={variant} className="capitalize">
      {severity}
    </Badge>
  )
}

export function IncidentStatusBadge({ status }: { status: string }) {
  const variant =
    status === 'open' ? 'destructive' : status === 'acknowledged' ? 'warning' : 'success'
  return (
    <Badge variant={variant} className="capitalize">
      {status === 'open' ? 'open' : status}
    </Badge>
  )
}
