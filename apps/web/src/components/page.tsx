import { AlertTriangleIcon, InboxIcon, Loader2Icon, RefreshCwIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { RACKY_STATUS_LABELS, type RackyStatus } from '@/components/branding/racky'
import { RackyBrand } from '@/components/branding/racky-brand'
import { InfoTip } from '@/components/info-tip'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { cn } from '@/lib/utils'

export function PageHeader({
  title,
  description,
  actions,
  children,
}: {
  title: string
  description?: string
  actions?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
        {description ? <p className="mt-0.5 text-xs text-muted-foreground">{description}</p> : null}
        {children}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  )
}

export function StatCard({
  label,
  value,
  detail,
  icon,
  tooltip,
  className,
}: {
  label: string
  value: ReactNode
  detail?: ReactNode
  icon?: ReactNode
  tooltip?: ReactNode
  className?: string
}) {
  return (
    <Card className={cn('overflow-hidden', className)}>
      <CardContent className="flex items-start justify-between gap-2 p-3">
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
            <span className="truncate">{label}</span>
            {tooltip ? <InfoTip label={`About ${label}`}>{tooltip}</InfoTip> : null}
          </div>
          <div className="mt-1 text-xl font-semibold tabular">{value}</div>
          {detail ? (
            <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{detail}</div>
          ) : null}
        </div>
        {icon ? <div className="text-muted-foreground">{icon}</div> : null}
      </CardContent>
    </Card>
  )
}

export function EmptyState({
  title,
  description,
  action,
  icon,
}: {
  title: string
  description?: string
  action?: ReactNode
  icon?: ReactNode
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-4 py-12 text-center">
      <div className="text-muted-foreground">{icon ?? <InboxIcon className="size-7" />}</div>
      <div className="text-sm font-medium">{title}</div>
      {description ? <p className="max-w-md text-xs text-muted-foreground">{description}</p> : null}
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  )
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const message = error instanceof Error ? error.message : 'Request failed'
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-4 py-10 text-center">
      <AlertTriangleIcon className="size-6 text-destructive" />
      <div className="text-sm font-medium">Unable to load data</div>
      <p className="max-w-md text-xs text-muted-foreground">{message}</p>
      {onRetry ? (
        <Button variant="outline" size="sm" onClick={onRetry}>
          <RefreshCwIcon /> Retry
        </Button>
      ) : null}
    </div>
  )
}

export function LoadingState({
  label = 'Loading data',
  mascot,
}: {
  label?: string
  mascot?: RackyStatus
}) {
  if (mascot) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
        <RackyBrand
          size={76}
          status={mascot}
          variant="compact"
          label={RACKY_STATUS_LABELS[mascot]}
        />
        <div className="flex items-center gap-2">
          <Loader2Icon className="size-4 animate-spin" /> {label}
        </div>
      </div>
    )
  }
  return (
    <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
      <Loader2Icon className="size-4 animate-spin" /> {label}
    </div>
  )
}
