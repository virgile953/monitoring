import type {
  MachineDetail,
  SpeedtestDTO,
  SpeedtestMachineDefaultsDTO,
  SpeedtestServerDTO,
  SpeedtestSettingsDTO,
} from '@monitoring/protocol'
import { SPEEDTEST_SERVER_SELECTION_STRATEGIES } from '@monitoring/protocol'
import { formatBytes, formatDate } from '@monitoring/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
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
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { serverLabel } from '@/features/speedtests/format'
import { AttemptLog, Detail } from '@/features/speedtests/presentation'
import { api, queryKeys } from '@/lib/api'

export function MachineDefaultsDialog({
  open,
  machine,
  onOpenChange,
}: {
  open: boolean
  machine: MachineDetail
  onOpenChange: (open: boolean) => void
}) {
  const queryClient = useQueryClient()
  const settingsQuery = useQuery({
    queryKey: queryKeys.settings,
    queryFn: () => api.get<{ speedtest: SpeedtestSettingsDTO }>('/settings'),
    enabled: open,
  })
  const defaults = useQuery({
    queryKey: queryKeys.speedtestMachineDefaults(machine.id),
    queryFn: () =>
      api.get<SpeedtestMachineDefaultsDTO>(`/machines/${machine.id}/speedtest-defaults`),
    enabled: open,
  })
  const servers = useQuery({
    queryKey: queryKeys.speedtestServers,
    queryFn: () => api.get<SpeedtestServerDTO[]>('/speedtest/servers'),
    enabled: open,
  })
  const [overrides, setOverrides] = useState<Partial<SpeedtestSettingsDTO>>({})
  useEffect(() => {
    if (open) setOverrides(defaults.data?.overrides ?? {})
  }, [open, defaults.data])
  const save = useMutation({
    mutationFn: () =>
      api.patch<SpeedtestMachineDefaultsDTO>(
        `/machines/${machine.id}/speedtest-defaults`,
        overrides,
      ),
    onSuccess: () => {
      toast.success('Machine speedtest defaults saved')
      void queryClient.invalidateQueries({
        queryKey: queryKeys.speedtestMachineDefaults(machine.id),
      })
      onOpenChange(false)
    },
    onError: (error) => toast.error(error.message),
  })
  const global = settingsQuery.data?.speedtest
  const set = <K extends keyof SpeedtestSettingsDTO>(
    key: K,
    value: SpeedtestSettingsDTO[K] | undefined,
  ) =>
    setOverrides((current) => {
      const next = { ...current }
      if (value === undefined) delete next[key]
      else next[key] = value
      return next
    })
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Speedtest defaults · {machine.displayName}</DialogTitle>
          <DialogDescription>
            Leave a field blank to inherit the global setting. Per-test overrides still win.
          </DialogDescription>
        </DialogHeader>
        {defaults.isLoading || settingsQuery.isLoading ? (
          <p className="text-xs text-muted-foreground">Loading…</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label className="text-[11px]">Provider</Label>
              <Select
                value={overrides.provider ?? 'inherit'}
                onValueChange={(value) =>
                  set(
                    'provider',
                    value === 'inherit' ? undefined : (value as SpeedtestSettingsDTO['provider']),
                  )
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="inherit">Inherit ({global?.provider})</SelectItem>
                  <SelectItem value="external-iperf3">External iPerf3</SelectItem>
                  <SelectItem value="internal-http">Internal HTTP</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">Transport</Label>
              <Select
                value={overrides.transport ?? 'inherit'}
                onValueChange={(value) =>
                  set('transport', value === 'inherit' ? undefined : (value as 'tcp' | 'udp'))
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="inherit">Inherit ({global?.transport})</SelectItem>
                  <SelectItem value="tcp">TCP</SelectItem>
                  <SelectItem value="udp">UDP</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">Server selection</Label>
              <Select
                value={overrides.serverSelection ?? 'inherit'}
                onValueChange={(value) =>
                  set(
                    'serverSelection',
                    value === 'inherit'
                      ? undefined
                      : (value as SpeedtestSettingsDTO['serverSelection']),
                  )
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="inherit">Inherit ({global?.serverSelection})</SelectItem>
                  {SPEEDTEST_SERVER_SELECTION_STRATEGIES.map((strategy) => (
                    <SelectItem key={strategy} value={strategy}>
                      {strategy.replaceAll('-', ' ')}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">Preferred server</Label>
              <Select
                value={overrides.preferredServerId ?? 'inherit'}
                onValueChange={(value) =>
                  set('preferredServerId', value === 'inherit' ? undefined : value)
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="inherit">
                    Inherit ({global?.preferredServerId ?? 'automatic'})
                  </SelectItem>
                  {(servers.data ?? []).map((server) => (
                    <SelectItem key={server.id} value={server.id}>
                      {server.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">IP version</Label>
              <Select
                value={overrides.ipVersion ?? 'inherit'}
                onValueChange={(value) =>
                  set('ipVersion', value === 'inherit' ? undefined : (value as 'auto' | '4' | '6'))
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="inherit">Inherit ({global?.ipVersion})</SelectItem>
                  <SelectItem value="auto">Automatic</SelectItem>
                  <SelectItem value="4">IPv4</SelectItem>
                  <SelectItem value="6">IPv6</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">Network interface</Label>
              <Input
                value={overrides.interfaceName ?? ''}
                placeholder={`inherit (${global?.interfaceName ?? 'auto'})`}
                onChange={(event) => set('interfaceName', event.target.value || undefined)}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">Streams</Label>
              <Input
                type="number"
                value={overrides.streams ?? ''}
                placeholder={`inherit (${global?.streams})`}
                onChange={(event) =>
                  set('streams', event.target.value === '' ? undefined : Number(event.target.value))
                }
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">Download duration (s)</Label>
              <Input
                type="number"
                value={overrides.downloadDurationSeconds ?? ''}
                placeholder={`inherit (${global?.downloadDurationSeconds})`}
                onChange={(event) =>
                  set(
                    'downloadDurationSeconds',
                    event.target.value === '' ? undefined : Number(event.target.value),
                  )
                }
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">Upload duration (s)</Label>
              <Input
                type="number"
                value={overrides.uploadDurationSeconds ?? ''}
                placeholder={`inherit (${global?.uploadDurationSeconds})`}
                onChange={(event) =>
                  set(
                    'uploadDurationSeconds',
                    event.target.value === '' ? undefined : Number(event.target.value),
                  )
                }
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">Warm-up (s)</Label>
              <Input
                type="number"
                value={overrides.warmupSeconds ?? ''}
                placeholder={`inherit (${global?.warmupSeconds})`}
                onChange={(event) =>
                  set(
                    'warmupSeconds',
                    event.target.value === '' ? undefined : Number(event.target.value),
                  )
                }
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">Max aggregate bitrate (Mbps)</Label>
              <Input
                type="number"
                value={overrides.maxAggregateBitrateMbps ?? ''}
                placeholder="inherit"
                onChange={(event) =>
                  set(
                    'maxAggregateBitrateMbps',
                    event.target.value === '' ? undefined : Number(event.target.value),
                  )
                }
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px]">Max estimated traffic (GiB)</Label>
              <Input
                type="number"
                value={
                  overrides.maxEstimatedTrafficBytes
                    ? Number((overrides.maxEstimatedTrafficBytes / 1024 ** 3).toFixed(2))
                    : ''
                }
                placeholder="inherit"
                onChange={(event) =>
                  set(
                    'maxEstimatedTrafficBytes',
                    event.target.value === ''
                      ? undefined
                      : Math.round(Number(event.target.value) * 1024 ** 3),
                  )
                }
              />
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button size="sm" disabled={save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? 'Saving…' : 'Save defaults'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function SpeedtestDetailsDialog({
  test,
  machineName,
  onOpenChange,
}: {
  test: SpeedtestDTO | null
  machineName: string
  onOpenChange: (open: boolean) => void
}) {
  if (!test) return null
  const snapshot = test.configSnapshot
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Speedtest details</DialogTitle>
          <DialogDescription>
            {machineName} · {formatDate(test.createdAt)} · snapshot taken at test start
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-2 text-xs sm:grid-cols-2">
          <Detail label="Status" value={test.status} />
          <Detail label="Error code" value={test.errorCode ?? '—'} />
          <Detail label="Provider / transport" value={`${test.provider} / ${test.transport}`} />
          <Detail label="Server" value={serverLabel(test)} />
          <Detail
            label="Host / resolved IP"
            value={`${test.targetHost || '—'} / ${test.resolvedIp ?? '—'}`}
          />
          <Detail
            label="Download / upload port"
            value={`${test.downloadPort ?? '—'} / ${test.uploadPort ?? '—'}`}
          />
          <Detail
            label="Requested / effective streams"
            value={`${test.requestedStreams ?? '—'} / ${test.effectiveStreams ?? '—'}`}
          />
          <Detail
            label="Requested duration (down/up)"
            value={`${test.downloadDurationSeconds ?? test.durationSeconds}s / ${test.uploadDurationSeconds ?? test.durationSeconds}s`}
          />
          <Detail
            label="Actual duration (down/up)"
            value={`${test.actualDownloadDurationMs ? `${(test.actualDownloadDurationMs / 1000).toFixed(1)}s` : '—'} / ${test.actualUploadDurationMs ? `${(test.actualUploadDurationMs / 1000).toFixed(1)}s` : '—'}`}
          />
          <Detail label="Port strategy" value={test.portStrategy ?? '—'} />
          <Detail
            label="Selection time"
            value={test.selectionMs !== null ? `${test.selectionMs} ms` : '—'}
          />
          <Detail label="Bytes transferred" value={formatBytes(test.bytesTransferred)} />
          <Detail
            label="Estimated traffic"
            value={test.estimatedTrafficBytes ? formatBytes(test.estimatedTrafficBytes) : '—'}
          />
        </div>
        {snapshot ? (
          <div className="rounded-md border p-2 text-[10px]">
            <div className="mb-1 font-medium text-muted-foreground">
              Effective settings snapshot
            </div>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap font-mono">
              {JSON.stringify(snapshot, null, 2)}
            </pre>
          </div>
        ) : null}
        <AttemptLog attempts={test.attempts} fallbacks={test.serverFallbacks} active={test.live} />
        {test.error ? <p className="text-xs text-destructive">{test.error}</p> : null}
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
