import type { AuditEventDTO } from '@monitoring/protocol'
import { formatDate } from '@monitoring/shared'
import { useQuery } from '@tanstack/react-query'
import { createRoute } from '@tanstack/react-router'
import { SearchIcon } from 'lucide-react'
import { useState } from 'react'
import { EmptyState, ErrorState, LoadingState, PageHeader } from '@/components/page'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { api, queryKeys } from '@/lib/api'
import { rootRoute } from '@/routes/root'

export const auditRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/audit',
  component: AuditPage,
})

function AuditPage() {
  const [search, setSearch] = useState('')
  const query = useQuery({
    queryKey: queryKeys.audit,
    queryFn: () => api.get<AuditEventDTO[]>('/audit?limit=250'),
  })
  if (query.isLoading) return <LoadingState />
  if (query.error) return <ErrorState error={query.error} onRetry={() => query.refetch()} />
  const events = (query.data ?? []).filter(
    (event) =>
      !search ||
      `${event.action} ${event.actorId ?? ''} ${event.targetType ?? ''} ${event.targetId ?? ''}`
        .toLowerCase()
        .includes(search.toLowerCase()),
  )
  return (
    <div>
      <PageHeader
        title="Audit logs"
        description="Privileged operations, enrollment and configuration changes. Secrets are never recorded."
      />
      <div className="relative mb-3 max-w-sm">
        <SearchIcon className="absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          className="h-8 pl-7 text-xs"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Filter action, actor or target"
        />
      </div>
      {!events.length ? (
        <EmptyState title="No audit events" />
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-xs">
            <thead className="bg-muted/40 text-left text-[10px] uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="px-3 py-2">Time</th>
                <th className="px-3 py-2">Actor</th>
                <th className="px-3 py-2">Action</th>
                <th className="px-3 py-2">Target</th>
                <th className="px-3 py-2">IP</th>
                <th className="px-3 py-2">Details</th>
              </tr>
            </thead>
            <tbody>
              {events.map((event) => (
                <tr key={event.id} className="border-t align-top">
                  <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                    {formatDate(event.at)}
                  </td>
                  <td className="px-3 py-2">
                    <Badge variant="outline">{event.actorType}</Badge>{' '}
                    <span className="font-mono text-[10px]">{event.actorId ?? 'system'}</span>
                  </td>
                  <td className="px-3 py-2 font-medium">{event.action}</td>
                  <td className="px-3 py-2 font-mono text-[10px]">
                    {event.targetType}:{event.targetId}
                  </td>
                  <td className="px-3 py-2 font-mono text-[10px] text-muted-foreground">
                    {event.ip ?? '—'}
                  </td>
                  <td className="max-w-72 px-3 py-2">
                    <code className="line-clamp-2 break-all text-[10px] text-muted-foreground">
                      {event.details ? JSON.stringify(event.details) : '—'}
                    </code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
