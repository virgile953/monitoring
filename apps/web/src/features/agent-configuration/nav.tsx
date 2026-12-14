import { Link } from '@tanstack/react-router'
import { ActivityIcon, InfoIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

const ITEMS = [
  { key: 'overview', label: 'Overview', path: '/settings/agent-configuration' },
  { key: 'global', label: 'Global defaults', path: '/settings/agent-configuration/global' },
  { key: 'profiles', label: 'Profiles', path: '/settings/agent-configuration/profiles' },
  {
    key: 'synchronization',
    label: 'Synchronization',
    path: '/settings/agent-configuration/synchronization',
  },
] as const

export type AgentConfigurationPage = (typeof ITEMS)[number]['key']

export function AgentConfigurationNav({ active }: { active: AgentConfigurationPage }) {
  return (
    <div className="mb-4 flex flex-wrap gap-1 rounded-lg border bg-muted/20 p-1">
      {ITEMS.map((item) => (
        <Link
          key={item.key}
          to={item.path}
          className={cn(
            'rounded-md px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-background hover:text-foreground',
            active === item.key && 'bg-background text-foreground shadow-sm',
          )}
        >
          {item.label}
        </Link>
      ))}
    </div>
  )
}

export function ViewerNotice({ isAdmin, message }: { isAdmin: boolean; message?: string }) {
  if (isAdmin) return null
  return (
    <div className="mb-4 flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
      <InfoIcon className="mt-0.5 size-4 shrink-0" />
      <span>
        {message ??
          'You have read-only access. An administrator can change agent configuration; the server enforces this boundary.'}
      </span>
    </div>
  )
}

export function AgentConfigurationHeaderIcon() {
  return <ActivityIcon className="size-4" />
}
