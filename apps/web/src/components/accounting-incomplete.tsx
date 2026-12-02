import { InfoIcon } from 'lucide-react'
import { InfoTip } from '@/components/info-tip'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

export function AccountingExplanation() {
  return (
    <div className="space-y-1.5">
      <p>
        Usage comes from each machine&apos;s network interface counters, not from provider billing
        figures.
      </p>
      <p>
        An interval is marked incomplete when more than 2 minutes pass between samples (for example
        while an agent is offline or suspended), or when a reboot or counter reset prevents a
        trustworthy delta.
      </p>
      <p>
        Traffic is never fabricated for those gaps, so totals and monthly projections can be lower
        than actual usage. Provider quotas are policy targets, not billing statements.
      </p>
    </div>
  )
}

export function AccountingInfoTip() {
  return (
    <InfoTip label="Why accounting can be incomplete">
      <AccountingExplanation />
    </InfoTip>
  )
}

export function AccountingIncompleteWarning({
  message,
  className,
}: {
  message: string
  className?: string
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className={cn(
            'flex cursor-help items-start gap-1 text-left text-[10px] text-amber-500 hover:text-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            className,
          )}
        >
          <span className="underline decoration-dotted underline-offset-2">{message}</span>
          <InfoIcon className="mt-px size-3 shrink-0" />
        </button>
      </TooltipTrigger>
      <TooltipContent
        side="bottom"
        className="max-w-80 whitespace-normal text-left text-[11px] leading-relaxed"
      >
        <AccountingExplanation />
      </TooltipContent>
    </Tooltip>
  )
}
