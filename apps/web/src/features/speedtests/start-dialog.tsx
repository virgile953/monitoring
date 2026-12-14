import type {
  MachineDetail,
  SpeedtestDTO,
  SpeedtestPreviewDTO,
  SpeedtestServerDTO,
  SpeedtestSettingsDTO,
} from '@monitoring/protocol'
import {
  formatSpeedtestCapacity,
  parsePortExpression,
  SPEEDTEST_IP_VERSIONS,
  SPEEDTEST_SERVER_SELECTION_STRATEGIES,
  SPEEDTEST_TRANSPORTS,
} from '@monitoring/protocol'
import { formatBytes } from '@monitoring/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDownIcon, PlayIcon, ServerIcon } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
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
import { ACTIVE_STATUSES, sourceUnavailableReason } from '@/features/speedtests/format'
import { NumberInput } from '@/features/speedtests/settings-fields'
import { api, type MachineListResponse, queryKeys } from '@/lib/api'
import { cn } from '@/lib/utils'

export function SpeedtestStartDialog({
  open,
  onOpenChange,
  machine,
  onStarted,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  machine: MachineDetail
  onStarted: (test: SpeedtestDTO) => void
}) {
  const queryClient = useQueryClient()
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [provider, setProvider] = useState<'external-iperf3' | 'internal-http' | 'custom'>(
    'external-iperf3',
  )
  const [serverSelection, setServerSelection] =
    useState<SpeedtestSettingsDTO['serverSelection']>('automatic')
  const [serverId, setServerId] = useState('')
  const [portExpression, setPortExpression] = useState('')
  const [customHost, setCustomHost] = useState('')
  const [customPorts, setCustomPorts] = useState('5200-5209')
  const [transport, setTransport] = useState<'tcp' | 'udp'>('tcp')
  const [direction, setDirection] = useState<'both' | 'download' | 'upload'>('both')
  const [downloadDuration, setDownloadDuration] = useState('10')
  const [uploadDuration, setUploadDuration] = useState('10')
  const [warmup, setWarmup] = useState('2')
  const [streams, setStreams] = useState('4')
  const [reportingInterval, setReportingInterval] = useState('500')
  const [ipVersion, setIpVersion] = useState<'auto' | '4' | '6'>('auto')
  const [interfaceName, setInterfaceName] = useState('')
  const [connectionTimeout, setConnectionTimeout] = useState('3000')
  const [sourceId, setSourceId] = useState(machine.id)
  const [confirmHighBandwidth, setConfirmHighBandwidth] = useState(false)
  const [initialized, setInitialized] = useState(false)

  useEffect(() => {
    if (!open) return
    setAdvancedOpen(false)
    setProvider('external-iperf3')
    setServerSelection('automatic')
    setServerId('')
    setPortExpression('')
    setCustomHost('')
    setCustomPorts('5200-5209')
    setTransport('tcp')
    setDirection('both')
    setDownloadDuration('10')
    setUploadDuration('10')
    setWarmup('2')
    setStreams('4')
    setReportingInterval('500')
    setIpVersion('auto')
    setInterfaceName('')
    setConnectionTimeout('3000')
    setSourceId(machine.id)
    setConfirmHighBandwidth(false)
    setInitialized(false)
  }, [open, machine.id])

  const machineList = useQuery({
    queryKey: queryKeys.machines,
    queryFn: () => api.get<MachineListResponse>('/machines'),
    enabled: open,
    refetchInterval: open ? 15_000 : false,
  })
  const servers = useQuery({
    queryKey: ['speedtest-servers'],
    queryFn: () => api.get<SpeedtestServerDTO[]>('/speedtest/servers'),
    enabled: open,
  })
  const sourceHistory = useQuery({
    queryKey: [...queryKeys.speedtests(sourceId), 'active-check'],
    queryFn: () => api.get<SpeedtestDTO[]>(`/machines/${sourceId}/speedtests?limit=5`),
    enabled: open && Boolean(sourceId),
    refetchInterval: open ? 5_000 : false,
  })
  const overrides = useMemo(
    () => ({
      provider,
      ...(provider === 'external-iperf3'
        ? {
            serverSelection,
            ...(serverSelection === 'manual' && serverId ? { preferredServerId: serverId } : {}),
            ...(portExpression.trim() ? { portExpression: portExpression.trim() } : {}),
          }
        : {}),
      ...(provider === 'custom' ? { host: customHost, portExpression: customPorts } : {}),
      ...(provider === 'internal-http' ? { mode: 'http' as const } : {}),
      transport,
      direction,
      downloadDurationSeconds: Number(downloadDuration),
      uploadDurationSeconds: Number(uploadDuration),
      warmupSeconds: Number(warmup),
      streams: Number(streams),
      reportingIntervalMs: Number(reportingInterval),
      ipVersion,
      interfaceName: interfaceName.trim() || null,
      connectionTimeoutMs: Number(connectionTimeout),
    }),
    [
      provider,
      serverSelection,
      serverId,
      portExpression,
      customHost,
      customPorts,
      transport,
      direction,
      downloadDuration,
      uploadDuration,
      warmup,
      streams,
      reportingInterval,
      ipVersion,
      interfaceName,
      connectionTimeout,
    ],
  )
  const previewBody = initialized ? overrides : {}
  const preview = useQuery({
    queryKey: ['speedtest-preview', sourceId, previewBody],
    queryFn: () =>
      api.post<SpeedtestPreviewDTO>(`/machines/${sourceId}/speedtests/preview`, previewBody),
    enabled: open && Boolean(sourceId),
    retry: false,
  })

  useEffect(() => {
    if (!open || initialized || !preview.data) return
    const effective = preview.data.settings
    setProvider(
      preview.data.provider === 'custom'
        ? 'custom'
        : preview.data.provider === 'internal-http'
          ? 'internal-http'
          : 'external-iperf3',
    )
    setServerSelection(effective.serverSelection)
    setServerId(effective.preferredServerId ?? '')
    setTransport(effective.transport)
    setDirection(effective.direction)
    setDownloadDuration(String(effective.downloadDurationSeconds))
    setUploadDuration(String(effective.uploadDurationSeconds))
    setWarmup(String(effective.warmupSeconds))
    setStreams(String(effective.streams))
    setReportingInterval(String(effective.reportingIntervalMs))
    setIpVersion(effective.ipVersion)
    setInterfaceName(effective.interfaceName ?? '')
    setConnectionTimeout(String(effective.connectionTimeoutMs))
    setInitialized(true)
  }, [open, initialized, preview.data])

  const machines = useMemo(() => {
    const rows = machineList.data?.machines ?? []
    return [...rows].sort((left, right) => {
      if (left.id === machine.id) return -1
      if (right.id === machine.id) return 1
      const leftUnavailable = sourceUnavailableReason(left) ? 1 : 0
      const rightUnavailable = sourceUnavailableReason(right) ? 1 : 0
      return leftUnavailable - rightUnavailable || left.displayName.localeCompare(right.displayName)
    })
  }, [machineList.data, machine.id])

  const source = machines.find((candidate) => candidate.id === sourceId)
  const sourceReason = source ? sourceUnavailableReason(source) : 'machine list is loading'
  const sourceActive = sourceHistory.data?.some((test) => ACTIVE_STATUSES.has(test.status)) ?? false
  const parsedPorts = portExpression.trim()
    ? parsePortExpression(portExpression, preview.data?.settings.maxExpandedPorts ?? 128)
    : null
  const customParsed = parsePortExpression(
    customPorts,
    preview.data?.settings.maxExpandedPorts ?? 128,
  )
  const numericLimitsError = (() => {
    if (!preview.data) return null
    const limits = preview.data.settings
    const values = [
      ['Download duration', Number(downloadDuration), 1, limits.maxDurationSeconds],
      ['Upload duration', Number(uploadDuration), 1, limits.maxDurationSeconds],
      ['Warm-up', Number(warmup), 0, 60],
      ['Streams', Number(streams), 1, limits.maxStreams],
      ['Reporting interval', Number(reportingInterval), 100, 5000],
      ['Connection timeout', Number(connectionTimeout), 500, 30000],
    ] as const
    for (const [label, value, minimum, maximum] of values) {
      if (!Number.isInteger(value) || value < minimum || value > maximum) {
        return `${label} must be a whole number between ${minimum} and ${maximum}`
      }
    }
    if (Number(warmup) > Math.min(Number(downloadDuration), Number(uploadDuration)) - 1) {
      return 'Warm-up must be shorter than the shortest measured direction'
    }
    return null
  })()
  const validationError =
    numericLimitsError ??
    (provider === 'custom' && !customHost.trim()
      ? 'Enter a custom hostname or IP address'
      : provider === 'custom' && !customParsed.valid
        ? (customParsed.error ?? 'Invalid custom ports')
        : parsedPorts && !parsedPorts.valid
          ? (parsedPorts.error ?? 'Invalid port expression')
          : provider === 'external-iperf3' && serverSelection === 'manual' && !serverId
            ? 'Select a server or use automatic selection'
            : preview.error
              ? preview.error.message
              : preview.data?.reason && !preview.data.canStart
                ? preview.data.reason
                : sourceReason
                  ? `${source?.displayName ?? 'The selected machine'} cannot run a speedtest: ${sourceReason}`
                  : sourceActive
                    ? 'A speedtest is already running on the selected machine'
                    : null)
  const needsConfirmation = Boolean(preview.data?.highBandwidth)
  const canSubmit =
    initialized &&
    !validationError &&
    !sourceActive &&
    Boolean(source) &&
    !sourceReason &&
    preview.data?.canStart !== false &&
    (!needsConfirmation || confirmHighBandwidth)

  const start = useMutation({
    mutationFn: () => {
      if (!source) throw new Error('Invalid speedtest configuration')
      return api.post<SpeedtestDTO>(`/machines/${source.id}/speedtests`, {
        ...overrides,
        confirmHighBandwidth,
      })
    },
    onSuccess: (test) => {
      toast.success(`Speedtest started on ${source?.displayName ?? 'machine'}`)
      void queryClient.invalidateQueries({ queryKey: queryKeys.speedtests(test.machineId) })
      onOpenChange(false)
      onStarted(test)
    },
    onError: (error) => toast.error(error.message),
  })

  const selectedCandidate =
    preview.data?.candidates.find((candidate) => candidate.serverId === serverId) ??
    preview.data?.candidates[0]
  const targetSummary =
    provider === 'internal-http'
      ? 'Monitoring server (internal HTTP)'
      : provider === 'custom'
        ? `Custom server · ${customHost || '—'} · ${customParsed.valid ? `${customParsed.count} port(s)` : 'invalid ports'}`
        : serverSelection === 'manual'
          ? selectedCandidate
            ? `${selectedCandidate.name} · ${selectedCandidate.host} · ${selectedCandidate.ports.length} port(s)`
            : 'Manual server not selected'
          : `${serverSelection === 'automatic' ? 'Automatic' : serverSelection.replaceAll('-', ' ')} selection · ${preview.data?.candidates.length ?? 0} eligible server(s)`

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[90vh] max-w-2xl overflow-y-auto"
        data-testid="speedtest-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ServerIcon className="size-4" /> Run speedtest
          </DialogTitle>
          <DialogDescription>
            Confirm the source machine, provider and effective settings. The agent selects the
            server and port locally and streams connection attempts back to this dialog.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-1.5 rounded-md border border-border/60 bg-muted/20 px-3 py-2 text-xs">
          <div>
            <span className="text-muted-foreground">Source:</span>{' '}
            <span className="font-medium">{source?.displayName ?? machine.displayName}</span>
            {source ? ` · ${source.status}` : ''}
          </div>
          <div data-testid="speedtest-target-summary">
            <span className="text-muted-foreground">Target:</span>{' '}
            <span className="font-medium">{targetSummary}</span>
          </div>
          <div>
            <span className="text-muted-foreground">Effective:</span>{' '}
            {provider === 'internal-http'
              ? 'internal HTTP transfer'
              : `${transport.toUpperCase()} · ${direction} · ${downloadDuration}/${uploadDuration}s · ${streams} streams · ${ipVersion === 'auto' ? 'auto IP' : `IPv${ipVersion}`}`}
          </div>
          <div data-testid="speedtest-estimate">
            <span className="text-muted-foreground">Estimated traffic:</span>{' '}
            <span className={needsConfirmation ? 'font-medium text-amber-600' : 'font-medium'}>
              {preview.data ? formatBytes(preview.data.estimatedTrafficBytes) : '—'}
            </span>
            {preview.data
              ? ` (${formatSpeedtestCapacity(Math.round(preview.data.estimatedMbps))} ceiling)`
              : ''}
          </div>
        </div>

        <p className="text-[10px] text-muted-foreground">
          External servers are shared infrastructure and may rate-limit repeated runs. The source
          agent needs the <code className="rounded bg-black/10 px-1">iperf3</code> binary installed.
          UDP requires a configured bitrate and never runs at maximum bandwidth.
        </p>

        <div>
          <button
            type="button"
            aria-expanded={advancedOpen}
            aria-controls="speedtest-advanced-options"
            data-testid="speedtest-advanced-toggle"
            className="flex w-full items-center justify-between rounded-md border border-border/60 px-2.5 py-1.5 text-xs font-medium hover:bg-muted/40"
            onClick={() => setAdvancedOpen((value) => !value)}
          >
            <span>Advanced options</span>
            <ChevronDownIcon
              className={cn('size-3.5 transition-transform', advancedOpen && 'rotate-180')}
            />
          </button>

          {advancedOpen ? (
            <div
              id="speedtest-advanced-options"
              data-testid="speedtest-advanced"
              className="mt-2 space-y-3 rounded-md border border-border/60 p-3"
            >
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="speedtest-provider">Provider</Label>
                  <Select
                    value={provider}
                    onValueChange={(value) =>
                      setProvider(value as 'external-iperf3' | 'internal-http' | 'custom')
                    }
                  >
                    <SelectTrigger
                      id="speedtest-provider"
                      data-testid="speedtest-provider"
                      className="w-full"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="external-iperf3">External iPerf3 registry</SelectItem>
                      <SelectItem value="internal-http">Internal HTTP (alternative)</SelectItem>
                      <SelectItem value="custom">Custom iPerf3 target</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="speedtest-source">Source machine</Label>
                  <Select value={sourceId} onValueChange={setSourceId}>
                    <SelectTrigger
                      id="speedtest-source"
                      data-testid="speedtest-source"
                      className="w-full"
                    >
                      <SelectValue placeholder="Select a machine" />
                    </SelectTrigger>
                    <SelectContent>
                      {machines.map((candidate) => {
                        const reason = sourceUnavailableReason(candidate)
                        return (
                          <SelectItem
                            key={candidate.id}
                            value={candidate.id}
                            disabled={reason !== null}
                            textValue={candidate.displayName}
                          >
                            {candidate.displayName} · {candidate.status}
                            {reason ? ` · ${reason}` : ''}
                          </SelectItem>
                        )
                      })}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {provider === 'external-iperf3' ? (
                <>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label>Server selection</Label>
                      <Select
                        value={serverSelection}
                        onValueChange={(value) =>
                          setServerSelection(value as SpeedtestSettingsDTO['serverSelection'])
                        }
                      >
                        <SelectTrigger data-testid="speedtest-server-selection" className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {SPEEDTEST_SERVER_SELECTION_STRATEGIES.map((strategy) => (
                            <SelectItem key={strategy} value={strategy}>
                              {strategy === 'automatic'
                                ? 'Automatic (balanced, recommended)'
                                : strategy.replaceAll('-', ' ')}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label>Server</Label>
                      <Select
                        value={serverId || 'none'}
                        onValueChange={(value) => setServerId(value === 'none' ? '' : value)}
                        disabled={serverSelection !== 'manual'}
                      >
                        <SelectTrigger data-testid="speedtest-server" className="w-full">
                          <SelectValue placeholder="Automatic" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">Automatic</SelectItem>
                          {(servers.data ?? []).map((server) => (
                            <SelectItem
                              key={server.id}
                              value={server.id}
                              disabled={!server.enabled}
                              textValue={server.name}
                            >
                              {server.name} · {server.host} ·{' '}
                              {formatSpeedtestCapacity(server.capacityMbps)}
                              {server.enabled ? '' : ' · disabled'}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="speedtest-ports">Port override (optional)</Label>
                    <Input
                      id="speedtest-ports"
                      data-testid="speedtest-port"
                      placeholder="For example 5202,5207,5204-5209"
                      value={portExpression}
                      onChange={(event) => setPortExpression(event.target.value)}
                    />
                    <p className="text-[10px] text-muted-foreground">
                      {parsedPorts
                        ? parsedPorts.valid
                          ? `${parsedPorts.count} valid ports, deduplicated automatically`
                          : parsedPorts.error
                        : 'Leave blank to use every port published by the selected server.'}
                    </p>
                  </div>
                </>
              ) : null}

              {provider === 'custom' ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="speedtest-custom-host">Custom hostname / IP</Label>
                    <Input
                      id="speedtest-custom-host"
                      value={customHost}
                      placeholder="speed.example.net"
                      onChange={(event) => setCustomHost(event.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="speedtest-custom-ports">Ports</Label>
                    <Input
                      id="speedtest-custom-ports"
                      value={customPorts}
                      onChange={(event) => setCustomPorts(event.target.value)}
                    />
                    <p className="text-[10px] text-muted-foreground">
                      {customParsed.valid
                        ? `${customParsed.count} valid ports`
                        : customParsed.error}
                    </p>
                  </div>
                </div>
              ) : null}

              {provider === 'internal-http' ? (
                <p className="rounded-md border border-border/60 bg-muted/20 px-2 py-1.5 text-[11px] text-muted-foreground">
                  Internal HTTP measures the agent ↔ monitoring server path with the configured
                  download/upload caps. It remains available for compatibility and does not use the
                  external registry.
                </p>
              ) : null}

              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                <div className="space-y-1">
                  <Label>Transport</Label>
                  <Select
                    value={transport}
                    onValueChange={(value) => setTransport(value as 'tcp' | 'udp')}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {SPEEDTEST_TRANSPORTS.map((value) => (
                        <SelectItem key={value} value={value}>
                          {value.toUpperCase()}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label>Direction</Label>
                  <Select
                    value={direction}
                    onValueChange={(value) => setDirection(value as 'both' | 'download' | 'upload')}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="both">Download and upload</SelectItem>
                      <SelectItem value="download">Download only</SelectItem>
                      <SelectItem value="upload">Upload only</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label>IP version</Label>
                  <Select
                    value={ipVersion}
                    onValueChange={(value) => setIpVersion(value as 'auto' | '4' | '6')}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {SPEEDTEST_IP_VERSIONS.map((value) => (
                        <SelectItem key={value} value={value}>
                          {value === 'auto' ? 'Automatic' : `IPv${value}`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <NumberInput
                  label="Download seconds"
                  testId="speedtest-download-duration"
                  value={downloadDuration}
                  onChange={setDownloadDuration}
                />
                <NumberInput
                  label="Upload seconds"
                  testId="speedtest-upload-duration"
                  value={uploadDuration}
                  onChange={setUploadDuration}
                />
                <NumberInput label="Warm-up seconds" value={warmup} onChange={setWarmup} />
                <NumberInput label="Streams" value={streams} onChange={setStreams} />
                <NumberInput
                  label="Reporting interval (ms)"
                  value={reportingInterval}
                  onChange={setReportingInterval}
                />
                <NumberInput
                  label="Connection timeout (ms)"
                  value={connectionTimeout}
                  onChange={setConnectionTimeout}
                />
                <div className="space-y-1">
                  <Label htmlFor="speedtest-interface">Network interface</Label>
                  <Input
                    id="speedtest-interface"
                    value={interfaceName}
                    placeholder="auto"
                    onChange={(event) => setInterfaceName(event.target.value)}
                  />
                </div>
              </div>

              {transport === 'udp' ? (
                <p className="text-[10px] text-amber-600 dark:text-amber-400">
                  UDP is rate-limited by the global maximum aggregate bitrate; it never runs at line
                  rate. The server must support UDP.
                </p>
              ) : null}
            </div>
          ) : null}
        </div>

        {preview.data && preview.data.candidates.length > 0 && provider === 'external-iperf3' ? (
          <div className="rounded-md border border-border/60 p-2 text-[10px]">
            <div className="mb-1 font-medium text-muted-foreground">Eligible candidates</div>
            <div className="space-y-0.5">
              {preview.data.candidates.map((candidate, index) => (
                <div key={candidate.serverId} className="flex justify-between font-mono">
                  <span>
                    {index + 1}. {candidate.name} · {candidate.host}
                  </span>
                  <span>{candidate.ports.length} ports</span>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {needsConfirmation ? (
          <label className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 px-2 py-1.5 text-[11px]">
            <input
              type="checkbox"
              data-testid="speedtest-confirm-high-bandwidth"
              checked={confirmHighBandwidth}
              onChange={(event) => setConfirmHighBandwidth(event.target.checked)}
            />
            <span>
              This test may transfer{' '}
              {preview.data ? formatBytes(preview.data.estimatedTrafficBytes) : 'a large amount'} of
              traffic. Confirm that this high-bandwidth test is intentional.
            </span>
          </label>
        ) : null}

        {validationError ? (
          <p className="text-xs text-destructive" data-testid="speedtest-validation">
            {validationError}
          </p>
        ) : null}

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            data-testid="speedtest-start"
            disabled={!canSubmit || start.isPending}
            onClick={() => start.mutate()}
          >
            <PlayIcon /> {start.isPending ? 'Starting…' : 'Start speedtest'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
