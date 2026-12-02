import type { MachineSummary, QuotaGroupDTO } from '@monitoring/protocol'
import { formatBytes, formatPercent } from '@monitoring/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createRoute, Link } from '@tanstack/react-router'
import { PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { AccountingIncompleteWarning } from '@/components/accounting-incomplete'
import { EmptyState, ErrorState, LoadingState, PageHeader } from '@/components/page'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import { api, type MachineListResponse, queryKeys } from '@/lib/api'
import { rootRoute } from '@/routes/root'
import { SettingsTabs } from './settings-layout'

export const quotasRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/provider-quotas',
  component: QuotasPage,
})

interface FormState {
  id?: string
  name: string
  provider: string
  outboundGb: string
  inboundGb: string
  resetDay: string
  threshold: string
  notes: string
  machineIds: string[]
}

const emptyForm: FormState = {
  name: '',
  provider: 'Custom',
  outboundGb: '',
  inboundGb: '',
  resetDay: '1',
  threshold: '90',
  notes: '',
  machineIds: [],
}

function QuotasPage() {
  const queryClient = useQueryClient()
  const quotas = useQuery({
    queryKey: queryKeys.quotas,
    queryFn: () => api.get<QuotaGroupDTO[]>('/quotas'),
  })
  const machines = useQuery({
    queryKey: queryKeys.machines,
    queryFn: () => api.get<MachineListResponse>('/machines'),
  })
  const [form, setForm] = useState<FormState | null>(null)
  const save = useMutation({
    mutationFn: (state: FormState) => {
      const body = {
        name: state.name,
        provider: state.provider,
        monthlyOutboundLimitBytes: state.outboundGb
          ? Math.round(Number(state.outboundGb) * 1024 ** 3)
          : null,
        monthlyInboundLimitBytes: state.inboundGb
          ? Math.round(Number(state.inboundGb) * 1024 ** 3)
          : null,
        resetDay: Number(state.resetDay),
        softThresholdPct: Number(state.threshold),
        notes: state.notes || null,
        machineIds: state.machineIds,
      }
      return state.id ? api.patch(`/quotas/${state.id}`, body) : api.post('/quotas', body)
    },
    onSuccess: () => {
      setForm(null)
      toast.success('Quota saved')
      void queryClient.invalidateQueries({ queryKey: queryKeys.quotas })
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Save failed'),
  })
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/quotas/${id}`),
    onSuccess: () => {
      toast.success('Quota removed')
      void queryClient.invalidateQueries({ queryKey: queryKeys.quotas })
    },
  })
  if (quotas.isLoading) return <LoadingState />
  if (quotas.error) return <ErrorState error={quotas.error} onRetry={() => quotas.refetch()} />
  return (
    <div>
      <PageHeader
        title="Provider quotas"
        description="Editable shared traffic allowances. Operating-system counters estimate usage and are not provider-authoritative billing measurements."
        actions={
          <Button size="sm" onClick={() => setForm({ ...emptyForm })}>
            <PlusIcon /> Add quota group
          </Button>
        }
      />
      <SettingsTabs active="quotas" />
      {!quotas.data?.length ? (
        <EmptyState
          title="No quota groups"
          description="Create a provider quota group to account traffic across one or more machines."
          action={
            <Button size="sm" variant="outline" onClick={() => setForm({ ...emptyForm })}>
              Add quota group
            </Button>
          }
        />
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {quotas.data.map((quota) => (
            <Card key={quota.id}>
              <CardHeader className="flex-row items-start justify-between gap-2">
                <div>
                  <CardTitle className="text-sm">{quota.name}</CardTitle>
                  <div className="mt-0.5 flex gap-1">
                    <Badge variant="outline">{quota.provider}</Badge>
                    <Badge variant="secondary">resets day {quota.resetDay}</Badge>
                  </div>
                </div>
                <div className="flex gap-1">
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    onClick={() =>
                      setForm({
                        id: quota.id,
                        name: quota.name,
                        provider: quota.provider,
                        outboundGb: quota.monthlyOutboundLimitBytes
                          ? String(quota.monthlyOutboundLimitBytes / 1024 ** 3)
                          : '',
                        inboundGb: quota.monthlyInboundLimitBytes
                          ? String(quota.monthlyInboundLimitBytes / 1024 ** 3)
                          : '',
                        resetDay: String(quota.resetDay),
                        threshold: String(quota.softThresholdPct),
                        notes: quota.notes ?? '',
                        machineIds: quota.machineIds,
                      })
                    }
                  >
                    <PencilIcon />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    onClick={() => confirm(`Delete ${quota.name}?`) && remove.mutate(quota.id)}
                  >
                    <Trash2Icon />
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <div>
                  <div className="mb-1 flex justify-between">
                    <span className="text-muted-foreground">Outbound this cycle</span>
                    <span className="tabular">
                      {formatBytes(quota.monthTxBytes)} /{' '}
                      {formatBytes(quota.monthlyOutboundLimitBytes)}
                    </span>
                  </div>
                  <Progress
                    value={quota.utilizationPct ?? 0}
                    indicatorClassName={
                      (quota.utilizationPct ?? 0) > 100
                        ? 'bg-destructive'
                        : (quota.utilizationPct ?? 0) > quota.softThresholdPct
                          ? 'bg-amber-500'
                          : undefined
                    }
                  />
                  <div className="mt-1 flex justify-between text-[10px] text-muted-foreground">
                    <span>{formatPercent(quota.utilizationPct)} used</span>
                    <span>projected {formatBytes(quota.projectedTxBytes)}</span>
                  </div>
                </div>
                <div className="flex justify-between text-muted-foreground">
                  <span>Inbound</span>
                  <span className="tabular">{formatBytes(quota.monthRxBytes)}</span>
                </div>
                {quota.incomplete ? (
                  <AccountingIncompleteWarning message="Accounting incomplete for this cycle due to telemetry gaps or counter resets." />
                ) : null}
                <div className="space-y-1">
                  {quota.machines.length ? (
                    quota.machines.map((machine) => (
                      <div key={machine.id} className="flex justify-between gap-2">
                        <Link
                          to="/machines/$machineId"
                          params={{ machineId: machine.id }}
                          className="truncate hover:underline"
                        >
                          {machine.displayName}
                        </Link>
                        <span className="shrink-0 font-mono text-[10px]">
                          ↑ {formatBytes(machine.txBytes)} · ↓ {formatBytes(machine.rxBytes)}
                        </span>
                      </div>
                    ))
                  ) : (
                    <span className="text-muted-foreground">No machines assigned</span>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      <Dialog open={Boolean(form)} onOpenChange={(open) => !open && setForm(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{form?.id ? 'Edit quota group' : 'New quota group'}</DialogTitle>
          </DialogHeader>
          {form ? (
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="col-span-2">
                <Label>Name</Label>
                <Input
                  className="mt-1 h-8"
                  value={form.name}
                  onChange={(event) => setForm({ ...form, name: event.target.value })}
                />
              </div>
              <div>
                <Label>Provider</Label>
                <Input
                  className="mt-1 h-8"
                  value={form.provider}
                  onChange={(event) => setForm({ ...form, provider: event.target.value })}
                />
              </div>
              <div>
                <Label>Reset day (UTC)</Label>
                <Input
                  type="number"
                  min={1}
                  max={28}
                  className="mt-1 h-8"
                  value={form.resetDay}
                  onChange={(event) => setForm({ ...form, resetDay: event.target.value })}
                />
              </div>
              <div>
                <Label>Outbound limit (GiB)</Label>
                <Input
                  type="number"
                  placeholder="Unlimited"
                  className="mt-1 h-8"
                  value={form.outboundGb}
                  onChange={(event) => setForm({ ...form, outboundGb: event.target.value })}
                />
              </div>
              <div>
                <Label>Inbound limit (GiB)</Label>
                <Input
                  type="number"
                  placeholder="Unlimited"
                  className="mt-1 h-8"
                  value={form.inboundGb}
                  onChange={(event) => setForm({ ...form, inboundGb: event.target.value })}
                />
              </div>
              <div>
                <Label>Soft threshold (%)</Label>
                <Input
                  type="number"
                  min={1}
                  max={100}
                  className="mt-1 h-8"
                  value={form.threshold}
                  onChange={(event) => setForm({ ...form, threshold: event.target.value })}
                />
              </div>
              <div className="col-span-2">
                <Label>Notes</Label>
                <Input
                  className="mt-1 h-8"
                  value={form.notes}
                  onChange={(event) => setForm({ ...form, notes: event.target.value })}
                />
              </div>
              <div className="col-span-2">
                <Label>Machines</Label>
                <div className="mt-1 max-h-36 space-y-1 overflow-y-auto rounded-md border p-2">
                  {(machines.data?.machines ?? []).map((machine: MachineSummary) => (
                    <label key={machine.id} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={form.machineIds.includes(machine.id)}
                        onChange={(event) =>
                          setForm({
                            ...form,
                            machineIds: event.target.checked
                              ? [...form.machineIds, machine.id]
                              : form.machineIds.filter((id) => id !== machine.id),
                          })
                        }
                      />
                      <span>{machine.displayName}</span>
                      <span className="ml-auto font-mono text-[10px] text-muted-foreground">
                        {machine.provider}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            </div>
          ) : null}
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setForm(null)}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={!form?.name || save.isPending}
              onClick={() => form && save.mutate(form)}
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
