import type { MachineSummary, SpeedtestDTO, SpeedtestServerDTO } from '@monitoring/protocol'
import { formatRelativeTime } from '@monitoring/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { api, queryKeys } from '@/lib/api'

interface SpeedtestProbeResult {
  id: string
  machineId: string
  status: string
  result: Record<string, unknown> | null
  error: string | null
  createdAt: number
  completedAt: number | null
}

export function ResetDialog({
  open,
  pending,
  onOpenChange,
  onConfirm,
}: {
  open: boolean
  pending: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
}) {
  const [confirmation, setConfirmation] = useState('')
  useEffect(() => {
    if (open) setConfirmation('')
  }, [open])
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Reset the server registry?</DialogTitle>
          <DialogDescription>
            This deletes every custom server and restores the factory list. Existing speedtest
            history keeps its configuration snapshot. Type RESET to continue.
          </DialogDescription>
        </DialogHeader>
        <Input value={confirmation} onChange={(event) => setConfirmation(event.target.value)} />
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="destructive"
            disabled={confirmation !== 'RESET' || pending}
            onClick={onConfirm}
          >
            {pending ? 'Resetting…' : 'Reset registry'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function ConnectivityDialog({
  server,
  machines,
  onOpenChange,
}: {
  server: SpeedtestServerDTO | null
  machines: MachineSummary[]
  onOpenChange: (open: boolean) => void
}) {
  const queryClient = useQueryClient()
  const [machineId, setMachineId] = useState(machines[0]?.id ?? '')
  const probes = useQuery({
    queryKey: queryKeys.speedtestProbes(server?.id ?? null),
    queryFn: () => api.get<SpeedtestProbeResult[]>(`/speedtest/servers/${server?.id}/probes`),
    enabled: Boolean(server),
    refetchInterval: 3000,
  })
  const probe = useMutation({
    mutationFn: () => api.post(`/speedtest/servers/${server?.id}/probe`, { machineId }),
    onSuccess: () => {
      toast.success('Connectivity test queued')
      void queryClient.invalidateQueries({
        queryKey: queryKeys.speedtestProbes(server?.id ?? null),
      })
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Probe failed'),
  })
  if (!server) return null
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Test {server.name} connectivity</DialogTitle>
          <DialogDescription>
            TCP reachability from an agent. iperf3 availability still requires an actual
            negotiation, so a connected port is not a guarantee.
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Select value={machineId} onValueChange={setMachineId}>
            <SelectTrigger className="w-full">
              <SelectValue placeholder="Select an agent" />
            </SelectTrigger>
            <SelectContent>
              {machines.map((machine) => (
                <SelectItem
                  key={machine.id}
                  value={machine.id}
                  disabled={machine.status !== 'online'}
                >
                  {machine.displayName} · {machine.status}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button size="sm" disabled={!machineId || probe.isPending} onClick={() => probe.mutate()}>
            Test
          </Button>
        </div>
        <div className="max-h-64 space-y-2 overflow-y-auto">
          {probes.data?.length ? (
            probes.data.map((entry) => (
              <div key={entry.id} className="rounded-md border p-2 text-[11px]">
                <div className="flex justify-between">
                  <span className="font-medium">{formatRelativeTime(entry.createdAt)}</span>
                  <Badge variant={entry.status === 'completed' ? 'success' : 'warning'}>
                    {entry.status}
                  </Badge>
                </div>
                {Array.isArray(entry.result?.results) ? (
                  <div className="mt-1 space-y-0.5">
                    {(
                      (entry.result?.results ?? []) as Array<{
                        port: number
                        connected: boolean
                        latencyMs?: number
                        code?: string
                      }>
                    ).map((result) => (
                      <div key={result.port} className="flex justify-between font-mono">
                        <span>{result.port}</span>
                        <span
                          className={result.connected ? 'text-emerald-500' : 'text-destructive'}
                        >
                          {result.connected
                            ? `connected · ${result.latencyMs?.toFixed(1)} ms`
                            : (result.code ?? 'failed')}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : null}
                {entry.error ? <p className="text-destructive">{entry.error}</p> : null}
              </div>
            ))
          ) : (
            <p className="text-xs text-muted-foreground">No connectivity probe yet.</p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function ResultsDialog({
  server,
  onOpenChange,
}: {
  server: SpeedtestServerDTO | null
  onOpenChange: (open: boolean) => void
}) {
  const results = useQuery({
    queryKey: queryKeys.speedtestResults(server?.id ?? null),
    queryFn: () => api.get<SpeedtestDTO[]>(`/speedtest/servers/${server?.id}/results?limit=10`),
    enabled: Boolean(server),
  })
  if (!server) return null
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Recent results · {server.name}</DialogTitle>
          <DialogDescription>Newest tests that recorded this server.</DialogDescription>
        </DialogHeader>
        {results.isLoading ? (
          <p className="text-xs text-muted-foreground">Loading…</p>
        ) : results.data?.length ? (
          <div className="max-h-80 overflow-y-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Latency</TableHead>
                  <TableHead>Down</TableHead>
                  <TableHead>Up</TableHead>
                  <TableHead>Ports</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {results.data.map((test) => (
                  <TableRow key={test.id}>
                    <TableCell className="text-[10px]">
                      {formatRelativeTime(test.createdAt)}
                    </TableCell>
                    <TableCell>
                      <Badge variant={test.status === 'completed' ? 'success' : 'outline'}>
                        {test.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="tabular">
                      {test.latencyMs !== null ? `${test.latencyMs.toFixed(1)} ms` : '—'}
                    </TableCell>
                    <TableCell className="tabular">
                      {test.downloadMbps !== null ? `${test.downloadMbps.toFixed(1)}` : '—'}
                    </TableCell>
                    <TableCell className="tabular">
                      {test.uploadMbps !== null ? `${test.uploadMbps.toFixed(1)}` : '—'}
                    </TableCell>
                    <TableCell className="font-mono text-[10px]">
                      {test.downloadPort ?? '—'} / {test.uploadPort ?? '—'}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">No results recorded for this server.</p>
        )}
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
