import { formatDate } from '@monitoring/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createRoute, Link } from '@tanstack/react-router'
import { SearchIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { EmptyState, ErrorState, LoadingState, PageHeader } from '@/components/page'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { api, queryKeys, type ServiceWithMachine } from '@/lib/api'
import { rootRoute } from '@/routes/root'

export const servicesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/services',
  component: ServicesPage,
})

function ServicesPage() {
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: queryKeys.services,
    queryFn: () => api.get<ServiceWithMachine[]>('/services'),
    refetchInterval: 30_000,
  })
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const mutation = useMutation({
    mutationFn: ({ service, monitored }: { service: ServiceWithMachine; monitored: boolean }) =>
      api.patch(`/services/${service.machineId}/${encodeURIComponent(service.name)}`, {
        monitored,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.services })
      toast.success('Service monitoring updated')
    },
    onError: (error) => toast.error(error.message),
  })
  if (query.isLoading) return <LoadingState label="Loading service inventory" />
  if (query.error) return <ErrorState error={query.error} onRetry={() => query.refetch()} />
  const services = query.data ?? []
  const term = search.toLowerCase()
  const filtered = services.filter(
    (service) =>
      (filter === 'all' ||
        (filter === 'failed'
          ? service.failed
          : filter === 'monitored'
            ? service.monitored
            : service.activeState === 'inactive')) &&
      (!term ||
        [service.name, service.description, service.machineName].some((value) =>
          value?.toLowerCase().includes(term),
        )),
  )
  const failed = services.filter((service) => service.failed).length
  return (
    <div>
      <PageHeader
        title="Services"
        description={`${services.length} systemd services reported · ${failed} failed · inactive units are not treated as failures unless monitored`}
      />
      <div className="mb-3 flex flex-wrap gap-2">
        <div className="relative min-w-56 flex-1">
          <SearchIcon className="absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            className="h-8 pl-7 text-xs"
            placeholder="Search services or machines"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <Select value={filter} onValueChange={setFilter}>
          <SelectTrigger className="h-8 w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All services</SelectItem>
            <SelectItem value="failed">Failed only</SelectItem>
            <SelectItem value="monitored">Monitored</SelectItem>
            <SelectItem value="inactive">Inactive</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {!filtered.length ? (
        <EmptyState
          title="No services found"
          description={
            services.length
              ? 'Adjust filters or select services to monitor.'
              : 'Service inventory appears after an agent with the systemd collector reports.'
          }
        />
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-xs">
            <thead className="bg-muted/40 text-left text-[10px] uppercase tracking-wider text-muted-foreground">
              <tr>
                {[
                  'Monitor',
                  'Service',
                  'Machine',
                  'Active',
                  'Substate',
                  'Unit file',
                  'Last change',
                ].map((header) => (
                  <th key={header} className="px-3 py-2 font-medium">
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.map((service) => (
                <tr
                  key={`${service.machineId}:${service.name}`}
                  className="border-t hover:bg-muted/30"
                >
                  <td className="px-3 py-2">
                    <Switch
                      checked={service.monitored}
                      disabled={mutation.isPending}
                      onCheckedChange={(checked) =>
                        mutation.mutate({ service, monitored: checked })
                      }
                      aria-label={`Monitor ${service.name}`}
                    />
                  </td>
                  <td className="px-3 py-2">
                    <div className="font-mono text-[11px]">{service.name}</div>
                    <div className="max-w-80 truncate text-[10px] text-muted-foreground">
                      {service.description ?? '—'}
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    <Link
                      to="/machines/$machineId"
                      params={{ machineId: service.machineId }}
                      className="hover:underline"
                    >
                      {service.machineName}
                    </Link>
                  </td>
                  <td className="px-3 py-2">
                    <Badge
                      variant={
                        service.failed
                          ? 'destructive'
                          : service.activeState === 'active'
                            ? 'success'
                            : 'outline'
                      }
                    >
                      {service.activeState}
                    </Badge>
                  </td>
                  <td className="px-3 py-2 font-mono text-[10px]">{service.subState}</td>
                  <td className="px-3 py-2 text-muted-foreground">
                    {service.unitFileState ?? '—'}
                  </td>
                  <td className="px-3 py-2 text-[10px] text-muted-foreground">
                    {formatDate(service.lastChangedAt)}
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
