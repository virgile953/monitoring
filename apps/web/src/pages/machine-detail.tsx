import type { ChartPoint, MachineDetail } from '@monitoring/protocol'
import {
  AVAILABILITY_POLICIES,
  CATEGORY_LABELS,
  formatBytes,
  formatBytesPerSecond,
  formatDate,
  formatDuration,
  formatNumber,
  formatPercent,
  formatRelativeTime,
  formatUptime,
  isTimeRangeKey,
  MACHINE_CATEGORIES,
  TIME_RANGES,
} from '@monitoring/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createRoute, Link } from '@tanstack/react-router'
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronLeftIcon,
  CircleCheckIcon,
  CircleXIcon,
  CpuIcon,
  HardDriveIcon,
  MemoryStickIcon,
  NetworkIcon,
  RefreshCwIcon,
  ServerIcon,
  ThermometerIcon,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { MetricChart } from '@/components/charts/metric-chart'
import { EmptyState, ErrorState, LoadingState, PageHeader } from '@/components/page'
import { SpeedtestPanel } from '@/components/speedtest-panel'
import { MachineStatusBadge, SeverityBadge, StatusDot } from '@/components/status'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { useChartPreferences } from '@/hooks/use-chart-preferences'
import { useLiveTelemetry } from '@/hooks/use-live'
import { useMachineTab, useTimeRangePreference } from '@/hooks/use-machine-preferences'
import { api, type HistoryResponse, type LatestTelemetryResponse, queryKeys } from '@/lib/api'
import { detailSmoothingEnabled } from '@/lib/chart-preferences'
import { isMachineTab } from '@/lib/machine-preferences'
import { cn } from '@/lib/utils'
import { AgentManagementPanel } from '@/pages/machine-management'
import { OperationsPanel } from '@/pages/machine-operations'
import { MachineProcesses } from '@/pages/machine-processes'
import { rootRoute, useSessionQuery } from '@/routes/root'

export const machineDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/machines/$machineId',
  component: MachineDetailPage,
})

const RANGE_OPTIONS = [...TIME_RANGES, { key: 'custom', label: 'Custom range', ms: 0 }] as const

function MachineDetailPage() {
  const { machineId } = machineDetailRoute.useParams()
  const queryClient = useQueryClient()
  const session = useSessionQuery()
  const isAdmin = session.data?.user.role === 'admin'
  const { preference, globalScope, updatePreference, setGlobalScope } =
    useTimeRangePreference(machineId)
  const [tab, setTab] = useMachineTab(machineId)
  const chartPreferences = useChartPreferences()
  const { range, customFrom, customTo } = preference
  const cpuMemorySmoothing = detailSmoothingEnabled(chartPreferences, range, 'cpuMemory')
  const storageSmoothing = detailSmoothingEnabled(chartPreferences, range, 'storage')
  const networkSmoothing = detailSmoothingEnabled(chartPreferences, range, 'network')
  const rangeDef = TIME_RANGES.find((item) => item.key === range)
  const customRangeValid = range === 'custom' && Boolean(customFrom) && Boolean(customTo)
  const customWindowMs = customRangeValid
    ? new Date(customTo).getTime() - new Date(customFrom).getTime()
    : 0
  const chartWindowMs = customWindowMs > 0 ? customWindowMs : (rangeDef?.ms ?? 3_600_000)
  const customDomain = useMemo<[number, number] | undefined>(
    () =>
      customRangeValid ? [new Date(customFrom).getTime(), new Date(customTo).getTime()] : undefined,
    [customRangeValid, customFrom, customTo],
  )

  const detail = useQuery({
    queryKey: queryKeys.machine(machineId),
    queryFn: () => api.get<MachineDetail>(`/machines/${machineId}`),
    refetchInterval: 10_000,
  })
  const history = useQuery({
    queryKey: [...queryKeys.history(machineId, range), customFrom, customTo],
    queryFn: () => {
      const to = customRangeValid ? new Date(customTo).getTime() : Date.now()
      const from = customRangeValid
        ? new Date(customFrom).getTime()
        : to - (rangeDef?.ms ?? 3_600_000)
      return api.get<HistoryResponse>(
        `/machines/${machineId}/history?from=${from}&to=${to}&resolution=auto`,
      )
    },
    enabled: !detail.isLoading && (range !== 'custom' || customRangeValid),
    refetchInterval: range === 'custom' ? false : 30_000,
  })
  const latest = useQuery({
    queryKey: queryKeys.latest(machineId),
    queryFn: () => api.get<LatestTelemetryResponse>(`/machines/${machineId}/latest`),
    refetchInterval: 10_000,
  })
  const live = useLiveTelemetry(machineId, 240)
  const liveIsFresh = live.length > 0 && Date.now() - (live[live.length - 1]?.t ?? 0) < 30_000

  const cpuRows = useMemo(() => {
    const rows = history.data
      ? rowsFor(history.data, [
          { key: 'cpu', source: 'cpu' },
          { key: 'memory', source: 'memory' },
        ])
      : []
    if (liveIsFresh && ['5m', '15m', '1h', '6h'].includes(range)) {
      for (const point of live) rows.push({ t: point.t, cpu: point.cpu, memory: point.memory })
    }
    return dedupeRows(rows)
  }, [history.data, live, liveIsFresh, range])
  const networkRows = useMemo(
    () =>
      history.data
        ? rowsFor(history.data, [
            { key: 'rx', source: 'netRx' },
            { key: 'tx', source: 'netTx' },
          ])
        : [],
    [history.data],
  )
  const storageRows = useMemo(
    () => (history.data ? rowsFor(history.data, [{ key: 'storage', source: 'storage' }]) : []),
    [history.data],
  )
  const diskRows = useMemo(
    () =>
      history.data
        ? rowsFor(history.data, [
            { key: 'read', source: 'diskRead' },
            { key: 'write', source: 'diskWrite' },
          ])
        : [],
    [history.data],
  )
  const temperatureRows = useMemo(
    () =>
      history.data ? rowsFor(history.data, [{ key: 'temperature', source: 'temperature' }]) : [],
    [history.data],
  )

  if (detail.isLoading) return <LoadingState label="Loading machine" />
  if (detail.error) return <ErrorState error={detail.error} onRetry={() => detail.refetch()} />
  const machine = detail.data as MachineDetail

  const current = latest.data?.snapshot ?? null
  const statusStale = machine.lastObservationAt
    ? Date.now() - machine.lastObservationAt > 45_000
    : true

  async function toggleMaintenance() {
    const active = machine.availabilityPolicy === 'maintenance'
    await api.patch(
      `/machines/${machine.id}`,
      active
        ? { availabilityPolicy: 'always-online', maintenanceUntil: null }
        : { availabilityPolicy: 'maintenance', maintenanceUntil: Date.now() + 3_600_000 },
    )
    toast.success(active ? 'Maintenance ended' : 'Machine placed in maintenance for 1 hour')
    await queryClient.invalidateQueries({ queryKey: queryKeys.machine(machine.id) })
  }

  async function approve() {
    await api.post(`/machines/${machine.id}/approve`)
    toast.success('Machine approved')
    await queryClient.invalidateQueries({ queryKey: queryKeys.machine(machine.id) })
    await queryClient.invalidateQueries({ queryKey: queryKeys.machines })
  }

  return (
    <div>
      <div className="mb-2 flex items-center gap-1 text-[11px] text-muted-foreground">
        <Link to="/machines" className="inline-flex items-center gap-0.5 hover:text-foreground">
          <ChevronLeftIcon className="size-3" /> Machines
        </Link>
        <span>/</span>
        <span>{machine.displayName}</span>
      </div>
      <PageHeader
        title={machine.displayName}
        description={`${machine.hostname}${machine.os ? ` · ${machine.os}${machine.osVersion ? ` ${machine.osVersion}` : ''}` : ''}${machine.architecture ? ` · ${machine.architecture}` : ''}`}
        actions={
          <>
            {isAdmin && machine.status === 'pending' ? (
              <Button size="sm" onClick={approve}>
                Approve enrollment
              </Button>
            ) : null}
            {isAdmin ? (
              <Button variant="outline" size="sm" onClick={toggleMaintenance}>
                {machine.availabilityPolicy === 'maintenance'
                  ? 'End maintenance'
                  : 'Maintenance 1h'}
              </Button>
            ) : null}
            <Button
              variant="outline"
              size="icon-sm"
              onClick={() => {
                detail.refetch()
                history.refetch()
                latest.refetch()
              }}
              aria-label="Refresh"
            >
              <RefreshCwIcon />
            </Button>
          </>
        }
      >
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <MachineStatusBadge status={machine.status} expectedOffline={machine.expectedOffline} />
          <Badge variant="outline">
            <ServerIcon /> {machine.provider ?? 'No provider'}
          </Badge>
          <Badge variant="outline">{CATEGORY_LABELS[machine.category]}</Badge>
          <Badge variant="outline">{machine.availabilityPolicy}</Badge>
          {machine.agentVersion ? (
            <Badge variant="outline">agent {machine.agentVersion}</Badge>
          ) : null}
          {machine.agentUpdateAvailable ? <Badge variant="warning">update available</Badge> : null}
          {machine.activeIncidents > 0 ? (
            <Badge variant="destructive">
              {machine.activeIncidents} active incident{machine.activeIncidents > 1 ? 's' : ''}
            </Badge>
          ) : null}
          <Badge variant={statusStale ? 'warning' : 'success'}>
            {statusStale ? 'last observed' : 'live'}
          </Badge>
          <span className="text-[10px] text-muted-foreground">
            Last seen {formatRelativeTime(machine.lastSeenAt)} · Uptime{' '}
            {formatUptime(machine.uptimeSeconds)}
          </span>
        </div>
      </PageHeader>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Select
          value={range}
          onValueChange={(value) => {
            if (value === 'custom' || isTimeRangeKey(value)) updatePreference({ range: value })
          }}
        >
          <SelectTrigger className="w-44" aria-label="Time range">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {RANGE_OPTIONS.map((option) => (
              <SelectItem key={option.key} value={option.key}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div
          className="flex h-8 items-center gap-2 rounded-md border border-input px-2.5"
          title="Choose whether this time range applies to every machine or only this one"
        >
          <Switch
            id="global-time-range"
            checked={globalScope}
            onCheckedChange={setGlobalScope}
            aria-label="Apply this range to all machines"
          />
          <Label htmlFor="global-time-range" className="text-[11px] text-muted-foreground">
            {globalScope ? 'All machines' : 'This machine'}
          </Label>
        </div>
        {range === 'custom' ? (
          <>
            <Input
              type="datetime-local"
              value={customFrom}
              onChange={(event) => updatePreference({ customFrom: event.target.value })}
              className="h-8 w-48 text-xs"
              aria-label="From"
            />
            <Input
              type="datetime-local"
              value={customTo}
              onChange={(event) => updatePreference({ customTo: event.target.value })}
              className="h-8 w-48 text-xs"
              aria-label="To"
            />
          </>
        ) : null}
        {history.data ? (
          <span className="text-[10px] text-muted-foreground">
            {history.data.resolution} resolution · {history.data.cpu.length} buckets
          </span>
        ) : null}
      </div>

      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
        <MiniStat
          label="CPU"
          value={formatPercent(current?.cpuPct ?? machine.cpuPct)}
          detail={
            current
              ? `${formatPercent(current.cpuUserPct)} user · ${formatPercent(current.cpuSystemPct)} sys`
              : 'no sample'
          }
          icon={<CpuIcon />}
        />
        <MiniStat
          label="Memory"
          value={formatPercent(
            current
              ? (current.memoryUsedBytes / current.memoryTotalBytes) * 100
              : machine.memoryPct,
          )}
          detail={`${formatBytes(current?.memoryUsedBytes ?? machine.memoryUsedBytes)} / ${formatBytes(current?.memoryTotalBytes ?? machine.memoryTotalBytes)}`}
          icon={<MemoryStickIcon />}
        />
        <MiniStat
          label="Storage"
          value={formatPercent(current?.storagePct ?? machine.storagePct)}
          detail={`${formatBytes(current?.storageUsedBytes ?? machine.storageUsedBytes)} / ${formatBytes(current?.storageTotalBytes ?? machine.storageTotalBytes)}`}
          icon={<HardDriveIcon />}
        />
        <MiniStat
          label="Network"
          value={formatBytesPerSecond(current?.netRxBps ?? machine.netRxBps)}
          detail={`↓ · ${formatBytesPerSecond(current?.netTxBps ?? machine.netTxBps)} ↑`}
          icon={<NetworkIcon />}
        />
        <MiniStat
          label="Temperature"
          value={current?.temperatureMaxC ? `${current.temperatureMaxC.toFixed(1)} °C` : '—'}
          detail={`${formatNumber(current?.processCount)} processes`}
          icon={<ThermometerIcon />}
        />
        <MiniStat
          label="Last observed"
          value={formatRelativeTime(current?.observedAt ?? machine.lastObservationAt)}
          detail={current ? formatDate(current.observedAt) : 'historical only'}
          icon={<CircleCheckIcon />}
        />
      </div>

      <Tabs
        value={tab}
        onValueChange={(value) => {
          if (isMachineTab(value)) setTab(value)
        }}
        className="mt-4"
      >
        <TabsList className="w-full justify-start overflow-x-auto">
          {(
            [
              ['overview', 'Overview'],
              ['cpu-memory', 'CPU & memory'],
              ['processes', 'Processes'],
              ['storage', 'Storage'],
              ['network', 'Network'],
              ['speedtest', 'Speedtest'],
              ['hardware', 'Hardware'],
              ['containers', 'Containers'],
              ['services', 'Services'],
              ['operations', 'Operations'],
              ['agent', 'Agent & SSH'],
              ['events', 'Events'],
              ['settings', 'Settings'],
            ] as const
          ).map(([value, label]) => (
            <TabsTrigger key={value} value={value} className="flex-none">
              {label}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="overview">
          <div className="grid grid-cols-1 gap-2 xl:grid-cols-2">
            <ChartCard
              title="CPU and memory"
              subtitle={
                history.isLoading
                  ? 'Loading history'
                  : `${range === 'custom' ? 'Custom range' : RANGE_OPTIONS.find((item) => item.key === range)?.label}`
              }
            >
              <MetricChart
                data={cpuRows}
                series={[
                  { key: 'cpu', label: 'CPU %', color: 'var(--chart-1)' },
                  { key: 'memory', label: 'Memory %', color: 'var(--chart-2)' },
                ]}
                yDomain={[0, 100]}
                yLabel="Percent"
                ariaLabel="CPU and memory history"
                smoothing={cpuMemorySmoothing}
                smoothingStrength={chartPreferences.strength}
                xWindowMs={customRangeValid ? undefined : chartWindowMs}
                xDomain={customDomain}
                height={240}
              />
            </ChartCard>
            <ChartCard title="Network throughput">
              <MetricChart
                data={networkRows}
                series={[
                  { key: 'rx', label: 'Download', color: 'var(--chart-2)' },
                  { key: 'tx', label: 'Upload', color: 'var(--chart-1)' },
                ]}
                yLabel="Bytes/s"
                ariaLabel="Network throughput history"
                smoothing={networkSmoothing}
                smoothingStrength={chartPreferences.strength}
                xWindowMs={customRangeValid ? undefined : chartWindowMs}
                xDomain={customDomain}
                height={240}
              />
            </ChartCard>
            <ChartCard title="System" className="xl:col-span-2">
              <div className="grid grid-cols-2 gap-x-8 gap-y-2 p-3 pt-0 text-xs md:grid-cols-4">
                <Info
                  label="Distribution"
                  value={`${machine.os ?? '—'} ${machine.osVersion ?? ''}`}
                />
                <Info label="Kernel" value={machine.kernel ?? '—'} />
                <Info label="Architecture" value={machine.architecture ?? '—'} />
                <Info label="First seen" value={formatDate(machine.firstSeenAt)} />
                <Info label="Boot ID" value={machine.bootId?.slice(0, 12) ?? '—'} mono />
                <Info label="Session" value={machine.sessionId?.slice(0, 12) ?? '—'} mono />
                <Info
                  label="Protocol"
                  value={machine.protocolVersion ? `v${machine.protocolVersion}` : '—'}
                />
                <Info label="IP addresses" value={machine.ipAddresses.join(', ') || '—'} mono />
              </div>
            </ChartCard>
            <Card className="xl:col-span-2">
              <CardHeader className="pb-1">
                <CardTitle className="text-xs">Recent availability events</CardTitle>
              </CardHeader>
              <CardContent className="p-3">
                <EventList events={machine.recentEvents} />
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="cpu-memory">
          <div className="grid grid-cols-1 gap-2 xl:grid-cols-2">
            <ChartCard title="CPU utilization">
              <MetricChart
                data={cpuRows}
                series={[{ key: 'cpu', label: 'CPU %', color: 'var(--chart-1)' }]}
                yDomain={[0, 100]}
                yLabel="Percent"
                ariaLabel="CPU history"
                smoothing={cpuMemorySmoothing}
                smoothingStrength={chartPreferences.strength}
                xWindowMs={customRangeValid ? undefined : chartWindowMs}
                xDomain={customDomain}
                height={260}
              />
            </ChartCard>
            <ChartCard title="Memory utilization">
              <MetricChart
                data={cpuRows}
                series={[{ key: 'memory', label: 'Memory %', color: 'var(--chart-2)' }]}
                yDomain={[0, 100]}
                yLabel="Percent"
                ariaLabel="Memory history"
                smoothing={cpuMemorySmoothing}
                smoothingStrength={chartPreferences.strength}
                xWindowMs={customRangeValid ? undefined : chartWindowMs}
                xDomain={customDomain}
                height={260}
              />
            </ChartCard>
          </div>
          <div className="mt-2 grid gap-2 lg:grid-cols-3">
            <Card>
              <CardHeader className="pb-1">
                <CardTitle className="text-xs">CPU breakdown</CardTitle>
              </CardHeader>
              <CardContent className="space-y-1.5 p-3 pt-1 text-xs">
                <Info label="Model" value={machine.inventory?.hardware.cpuModel ?? '—'} />
                <Info
                  label="Physical / logical"
                  value={`${machine.inventory?.hardware.physicalCores ?? '—'} / ${machine.inventory?.hardware.logicalCores ?? '—'}`}
                />
                <Info
                  label="Load 1 / 5 / 15"
                  value={
                    current
                      ? `${current.load1?.toFixed(2) ?? '—'} / ${current.load5?.toFixed(2) ?? '—'} / ${current.load15?.toFixed(2) ?? '—'}`
                      : '—'
                  }
                />
                <Info
                  label="User / system"
                  value={
                    current
                      ? `${formatPercent(current.cpuUserPct)} / ${formatPercent(current.cpuSystemPct)}`
                      : '—'
                  }
                />
                <Info
                  label="I/O wait / steal"
                  value={
                    current
                      ? `${formatPercent(current.cpuIowaitPct)} / ${formatPercent(current.cpuStealPct)}`
                      : '—'
                  }
                />
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-1">
                <CardTitle className="text-xs">Memory breakdown</CardTitle>
              </CardHeader>
              <CardContent className="space-y-1.5 p-3 pt-1 text-xs">
                <Info
                  label="Total"
                  value={formatBytes(current?.memoryTotalBytes ?? machine.memoryTotalBytes)}
                />
                <Info
                  label="Used"
                  value={formatBytes(current?.memoryUsedBytes ?? machine.memoryUsedBytes)}
                />
                <Info label="Available" value={formatBytes(current?.memoryAvailableBytes)} />
                <Info label="Cached" value={formatBytes(current?.memoryCachedBytes)} />
                <Info
                  label="Swap used"
                  value={`${formatBytes(current?.swapUsedBytes)} / ${formatBytes(current?.swapTotalBytes)}`}
                />
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-1">
                <CardTitle className="text-xs">Per-core utilization</CardTitle>
              </CardHeader>
              <CardContent className="p-3 pt-1">
                {current?.perCore.length ? (
                  <div className="space-y-1">
                    {current.perCore.map((value, index) => (
                      <div key={index} className="flex items-center gap-2 text-[10px]">
                        <span className="w-8 text-muted-foreground">#{index}</span>
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                          <div
                            className="h-full bg-[var(--chart-1)]"
                            style={{ width: `${value ?? 0}%` }}
                          />
                        </div>
                        <span className="w-10 text-right tabular">{formatPercent(value)}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <EmptyState
                    title="No per-core sample"
                    description="Per-core utilization appears after two collection intervals."
                  />
                )}
              </CardContent>
            </Card>
          </div>
          {temperatureRows.length ? (
            <ChartCard title="Temperature" className="mt-2">
              <MetricChart
                data={temperatureRows}
                series={[{ key: 'temperature', label: 'Temperature °C', color: 'var(--chart-4)' }]}
                yLabel="°C"
                ariaLabel="Temperature history"
                smoothing={cpuMemorySmoothing}
                smoothingStrength={chartPreferences.strength}
                xWindowMs={customRangeValid ? undefined : chartWindowMs}
                xDomain={customDomain}
                height={200}
              />
            </ChartCard>
          ) : null}
        </TabsContent>

        <TabsContent value="processes">
          <MachineProcesses machineId={machineId} machineStatus={machine.status} />
        </TabsContent>

        <TabsContent value="storage">
          <div className="grid grid-cols-1 gap-2 xl:grid-cols-2">
            <ChartCard title="Filesystem utilization">
              <MetricChart
                data={storageRows}
                series={[{ key: 'storage', label: 'Capacity used %', color: 'var(--chart-3)' }]}
                yDomain={[0, 100]}
                yLabel="Percent"
                ariaLabel="Storage history"
                smoothing={storageSmoothing}
                smoothingStrength={chartPreferences.strength}
                xWindowMs={customRangeValid ? undefined : chartWindowMs}
                xDomain={customDomain}
                height={240}
              />
            </ChartCard>
            <ChartCard title="Disk I/O">
              <MetricChart
                data={diskRows}
                series={[
                  { key: 'read', label: 'Read', color: 'var(--chart-2)' },
                  { key: 'write', label: 'Write', color: 'var(--chart-4)' },
                ]}
                yLabel="Bytes/s"
                ariaLabel="Disk I/O history"
                smoothing={storageSmoothing}
                smoothingStrength={chartPreferences.strength}
                xWindowMs={customRangeValid ? undefined : chartWindowMs}
                xDomain={customDomain}
                height={240}
              />
            </ChartCard>
          </div>
          <Card className="mt-2">
            <CardHeader className="pb-1">
              <CardTitle className="text-xs">Mounted filesystems</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {latest.data?.filesystems.length ? (
                <Table
                  headers={['Mount', 'Device', 'Type', 'Used', 'Free', 'Capacity', '']}
                  rows={latest.data.filesystems.map((fs) => [
                    fs.mount,
                    fs.device,
                    fs.fsType,
                    formatBytes(fs.usedBytes),
                    formatBytes(fs.availableBytes),
                    <CapacityBar key={fs.mount} pct={(fs.usedBytes / fs.totalBytes) * 100} />,
                    fs.readOnly ? (
                      <Badge key="ro" variant="outline">
                        read-only
                      </Badge>
                    ) : (
                      ''
                    ),
                  ])}
                />
              ) : (
                <EmptyState
                  title="No filesystem samples"
                  description="Filesystem capacity is collected every 30 seconds."
                />
              )}
            </CardContent>
          </Card>
          <Card className="mt-2">
            <CardHeader className="pb-1">
              <CardTitle className="text-xs">Block devices</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {latest.data?.disks.length ? (
                <Table
                  headers={[
                    'Device',
                    'Read total',
                    'Write total',
                    'Read IOPS',
                    'Write IOPS',
                    'Utilization',
                    'Latency',
                  ]}
                  rows={latest.data.disks.map((disk) => [
                    disk.device,
                    formatBytes(disk.readBytes),
                    formatBytes(disk.writeBytes),
                    formatNumber(disk.readOps),
                    formatNumber(disk.writeOps),
                    formatPercent(disk.utilizationPct),
                    disk.latencyMs !== null ? `${disk.latencyMs.toFixed(2)} ms` : '—',
                  ])}
                />
              ) : (
                <EmptyState
                  title="No disk counters"
                  description="Disk I/O is sampled every 5 seconds."
                />
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="network">
          <ChartCard title="Throughput">
            <MetricChart
              data={networkRows}
              series={[
                { key: 'rx', label: 'Download', color: 'var(--chart-2)' },
                { key: 'tx', label: 'Upload', color: 'var(--chart-1)' },
              ]}
              yLabel="Bytes/s"
              ariaLabel="Network history"
              smoothing={networkSmoothing}
              smoothingStrength={chartPreferences.strength}
              xWindowMs={customRangeValid ? undefined : chartWindowMs}
              xDomain={customDomain}
              height={260}
            />
          </ChartCard>
          <Card className="mt-2">
            <CardHeader className="pb-1">
              <CardTitle className="text-xs">Interfaces</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {machine.interfaces.length ? (
                <Table
                  headers={[
                    'Interface',
                    'Classification',
                    'State',
                    'Speed',
                    'Addresses',
                    'Accounting',
                  ]}
                  rows={machine.interfaces.map((iface) => [
                    iface.name,
                    <Badge key={iface.id} variant="secondary">
                      {iface.classification}
                    </Badge>,
                    iface.linkUp === null ? (
                      '—'
                    ) : iface.linkUp ? (
                      <span key="up" className="inline-flex items-center gap-1">
                        <StatusDot status="online" />
                        Up
                      </span>
                    ) : (
                      <span key="down" className="inline-flex items-center gap-1">
                        <StatusDot status="offline" />
                        Down
                      </span>
                    ),
                    iface.speedMbps ? `${iface.speedMbps} Mbps` : '—',
                    iface.addresses.join(', ') || '—',
                    iface.accounting ? (
                      <Badge key="a" variant="success">
                        authoritative
                      </Badge>
                    ) : (
                      ''
                    ),
                  ])}
                />
              ) : (
                <EmptyState title="No interfaces reported" />
              )}
            </CardContent>
          </Card>
          <Card className="mt-2">
            <CardHeader className="pb-1">
              <CardTitle className="text-xs">Latest counters</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {latest.data?.network.length ? (
                <Table
                  headers={[
                    'Interface',
                    'Received',
                    'Transmitted',
                    'RX errors',
                    'TX errors',
                    'Dropped',
                    'Rate',
                  ]}
                  rows={latest.data.network.map((iface) => [
                    iface.interface,
                    formatBytes(iface.rxBytes),
                    formatBytes(iface.txBytes),
                    formatNumber(iface.rxErrors),
                    formatNumber(iface.txErrors),
                    formatNumber(iface.rxDropped + iface.txDropped),
                    `${formatBytesPerSecond(iface.rxBps)} ↓ / ${formatBytesPerSecond(iface.txBps)} ↑`,
                  ])}
                />
              ) : null}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="speedtest">
          <SpeedtestPanel machine={machine} isAdmin={isAdmin} />
        </TabsContent>

        <TabsContent value="hardware">
          <div className="grid gap-2 md:grid-cols-2">
            <Card>
              <CardHeader className="pb-1">
                <CardTitle className="text-xs">CPU</CardTitle>
              </CardHeader>
              <CardContent className="space-y-1.5 p-3 pt-1 text-xs">
                <Info label="Model" value={machine.inventory?.hardware.cpuModel ?? '—'} />
                <Info
                  label="Physical cores"
                  value={machine.inventory?.hardware.physicalCores ?? '—'}
                />
                <Info
                  label="Logical cores"
                  value={machine.inventory?.hardware.logicalCores ?? '—'}
                />
                <Info
                  label="Total memory"
                  value={formatBytes(machine.inventory?.hardware.totalMemoryBytes)}
                />
                <Info
                  label="Virtualization"
                  value={machine.inventory?.hardware.virtualization ?? '—'}
                />
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-1">
                <CardTitle className="text-xs">System board</CardTitle>
              </CardHeader>
              <CardContent className="space-y-1.5 p-3 pt-1 text-xs">
                <Info
                  label="Motherboard"
                  value={joinHardware(machine.inventory?.hardware.motherboard)}
                />
                <Info label="BIOS" value={joinHardware(machine.inventory?.hardware.bios)} />
                <Info label="Kernel" value={machine.kernel ?? '—'} />
                <Info label="Boot time" value={formatDate(machine.inventory?.system.bootTime)} />
                <Info label="Timezone" value={machine.inventory?.system.timezone ?? '—'} />
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-1">
                <CardTitle className="text-xs">Storage devices</CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                {(machine.inventory?.hardware.storageDevices ?? []).length ? (
                  <Table
                    headers={['Device', 'Model', 'Size', 'Rotational', 'SMART']}
                    rows={(machine.inventory?.hardware.storageDevices ?? []).map((device) => [
                      device.name,
                      device.model ?? '—',
                      formatBytes(device.sizeBytes),
                      device.rotational === null ? '—' : device.rotational ? 'HDD' : 'SSD',
                      device.smartHealthy === null
                        ? 'unavailable'
                        : device.smartHealthy
                          ? 'healthy'
                          : 'failing',
                    ])}
                  />
                ) : (
                  <EmptyState title="No storage inventory" />
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-1">
                <CardTitle className="text-xs">GPUs and sensors</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 p-3 pt-1 text-xs">
                {(machine.inventory?.hardware.gpus ?? []).length ? (
                  (machine.inventory?.hardware.gpus ?? []).map((gpu) => (
                    <div key={gpu.name}>
                      <div className="font-medium">{gpu.name}</div>
                      <div className="text-muted-foreground">
                        {formatBytes(gpu.memoryBytes)} · {gpu.driver ?? 'unknown driver'}
                      </div>
                    </div>
                  ))
                ) : (
                  <p className="text-muted-foreground">No GPU detected.</p>
                )}
                <div>
                  <span className="text-muted-foreground">Thermal sensors:</span>{' '}
                  {(machine.inventory?.hardware.thermalSensors ?? []).join(', ') || 'none'}
                </div>
                {machine.inventory ? (
                  <div className="text-[10px] text-muted-foreground">
                    Inventory collected {formatDate(machine.inventory.collectedAt)}
                  </div>
                ) : null}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="containers">
          <Card>
            <CardContent className="p-0">
              {machine.containers.length ? (
                <Table
                  headers={[
                    'Name',
                    'Image',
                    'State',
                    'Health',
                    'CPU',
                    'Memory',
                    'Restarts',
                    'Started',
                  ]}
                  rows={machine.containers.map((container) => [
                    <span key={container.id} className="font-medium">
                      {container.name}
                    </span>,
                    <span key="img" className="font-mono text-[10px]">
                      {container.image}
                    </span>,
                    <Badge
                      key="state"
                      variant={container.state === 'running' ? 'success' : 'outline'}
                    >
                      {container.state}
                    </Badge>,
                    container.health ?? '—',
                    formatPercent(container.cpuPct),
                    container.memoryBytes !== null
                      ? `${formatBytes(container.memoryBytes)}${container.memoryLimitBytes ? ` / ${formatBytes(container.memoryLimitBytes)}` : ''}`
                      : '—',
                    container.restartCount,
                    container.startedAt ? formatRelativeTime(container.startedAt) : '—',
                  ])}
                />
              ) : (
                <EmptyState
                  title="No containers reported"
                  description="Docker monitoring is optional and requires a scoped Docker socket proxy on the agent host."
                />
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="services">
          <Card>
            <CardContent className="p-0">
              {machine.services.length ? (
                <Table
                  headers={['Service', 'Description', 'Load', 'Active', 'Substate', 'Failed']}
                  rows={machine.services.map((service) => [
                    <span key={service.name} className="font-mono text-[10px]">
                      {service.name}
                    </span>,
                    service.description ?? '—',
                    service.loadState,
                    service.activeState,
                    service.subState,
                    service.failed ? (
                      <Badge key="failed" variant="destructive">
                        failed
                      </Badge>
                    ) : (
                      <Badge key="ok" variant="outline">
                        no
                      </Badge>
                    ),
                  ])}
                />
              ) : (
                <EmptyState
                  title="No systemd services reported"
                  description="Service inventory is collected every 30 seconds where systemd is available."
                />
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="operations">
          <OperationsPanel
            machine={machine}
            isAdmin={isAdmin}
            onChanged={() => {
              detail.refetch()
            }}
          />
        </TabsContent>

        <TabsContent value="agent">
          <AgentManagementPanel
            machine={machine}
            isAdmin={isAdmin}
            onChanged={() => {
              detail.refetch()
            }}
          />
        </TabsContent>

        <TabsContent value="events">
          <Card>
            <CardContent className="p-3">
              <EventList events={machine.recentEvents} />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="settings">
          {isAdmin ? (
            <MachineSettings
              machine={machine}
              onSaved={() => {
                detail.refetch()
                latest.refetch()
              }}
            />
          ) : (
            <Card>
              <CardContent className="p-6 text-center text-sm text-muted-foreground">
                Administrator access is required to edit machine settings.
              </CardContent>
            </Card>
          )}
        </TabsContent>
      </Tabs>
    </div>
  )
}

function MachineSettings({ machine, onSaved }: { machine: MachineDetail; onSaved: () => void }) {
  const [displayName, setDisplayName] = useState(machine.displayName)
  const [category, setCategory] = useState(machine.category)
  const [policy, setPolicy] = useState(machine.availabilityPolicy)
  const [provider, setProvider] = useState(machine.provider ?? '')
  const [tags, setTags] = useState(machine.tags.join(', '))
  const [notes, setNotes] = useState(machine.notes ?? '')
  const [unreachable, setUnreachable] = useState(String(machine.unreachableAfterSeconds))
  const [offline, setOffline] = useState(String(machine.offlineAfterSeconds))
  const [grace, setGrace] = useState(String(machine.incidentGraceSeconds))
  const [muted, setMuted] = useState(machine.incidentsMuted)
  const mutation = useMutation({
    mutationFn: () =>
      api.patch(`/machines/${machine.id}`, {
        displayName,
        category,
        availabilityPolicy: policy,
        provider: provider || null,
        tags: tags
          .split(',')
          .map((tag) => tag.trim())
          .filter(Boolean),
        notes: notes || null,
        unreachableAfterSeconds: Number(unreachable),
        offlineAfterSeconds: Number(offline),
        incidentGraceSeconds: Number(grace),
        incidentsMuted: muted,
      }),
    onSuccess: () => {
      toast.success('Machine settings saved')
      onSaved()
    },
    onError: (error) => toast.error(error.message),
  })
  return (
    <Card>
      <CardContent className="grid max-w-3xl gap-3 p-4 md:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="display-name">Display name</Label>
          <Input
            id="display-name"
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label>Category</Label>
          <Select
            value={category}
            onValueChange={(value) => setCategory(value as MachineDetail['category'])}
          >
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MACHINE_CATEGORIES.map((value) => (
                <SelectItem key={value} value={value}>
                  {CATEGORY_LABELS[value]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label>Availability policy</Label>
          <Select
            value={policy}
            onValueChange={(value) => setPolicy(value as MachineDetail['availabilityPolicy'])}
          >
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {AVAILABILITY_POLICIES.map((value) => (
                <SelectItem key={value} value={value}>
                  {value}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="provider">Provider</Label>
          <Input
            id="provider"
            value={provider}
            onChange={(event) => setProvider(event.target.value)}
            placeholder="OVHcloud, Oracle, homelab…"
          />
        </div>
        <div className="space-y-1 md:col-span-2">
          <Label htmlFor="tags">Tags</Label>
          <Input
            id="tags"
            value={tags}
            onChange={(event) => setTags(event.target.value)}
            placeholder="production, arm64, jellyfin"
          />
        </div>
        <div className="grid grid-cols-3 gap-2 md:col-span-2">
          <div className="space-y-1">
            <Label htmlFor="unreachable">Unreachable after (s)</Label>
            <Input
              id="unreachable"
              type="number"
              min={10}
              max={600}
              value={unreachable}
              onChange={(event) => setUnreachable(event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="offline">Offline after (s)</Label>
            <Input
              id="offline"
              type="number"
              min={20}
              max={3600}
              value={offline}
              onChange={(event) => setOffline(event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="grace">Standard resolution time (s)</Label>
            <Input
              id="grace"
              type="number"
              min={0}
              max={3600}
              value={grace}
              onChange={(event) => setGrace(event.target.value)}
            />
            <p className="text-[10px] leading-tight text-muted-foreground">
              Silence beyond this raises a warning; double it escalates to critical.
            </p>
          </div>
        </div>
        <div className="space-y-1 md:col-span-2">
          <Label htmlFor="notes">Notes</Label>
          <Textarea
            id="notes"
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            rows={2}
          />
        </div>
        <div className="flex items-center gap-2 md:col-span-2">
          <Switch id="mute" checked={muted} onCheckedChange={setMuted} />
          <Label htmlFor="mute">Mute incidents for this machine</Label>
        </div>
        <div className="md:col-span-2">
          <Button onClick={() => mutation.mutate()} disabled={mutation.isPending}>
            {mutation.isPending ? 'Saving…' : 'Save settings'}
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

function MiniStat({
  label,
  value,
  detail,
  icon,
}: {
  label: string
  value: string
  detail: string
  icon: React.ReactNode
}) {
  return (
    <Card>
      <CardContent className="p-3">
        <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-muted-foreground">
          <span>{label}</span>
          <span className="[&_svg]:size-3.5">{icon}</span>
        </div>
        <div className="mt-1 text-lg font-semibold tabular">{value}</div>
        <div className="truncate text-[10px] text-muted-foreground">{detail}</div>
      </CardContent>
    </Card>
  )
}

function ChartCard({
  title,
  subtitle,
  children,
  className,
}: {
  title: string
  subtitle?: string
  children: React.ReactNode
  className?: string
}) {
  return (
    <Card className={className}>
      <CardHeader className="pb-0">
        <div className="flex items-center justify-between">
          <CardTitle className="text-xs">{title}</CardTitle>
          {subtitle ? <span className="text-[10px] text-muted-foreground">{subtitle}</span> : null}
        </div>
      </CardHeader>
      <CardContent className="p-2">
        {children}
        <p className="px-2 pb-1 pt-1 text-[10px] text-muted-foreground">
          Line breaks indicate periods without telemetry.
        </p>
      </CardContent>
    </Card>
  )
}

function Info({ label, value, mono }: { label: string; value: React.ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-border/50 pb-1 last:border-0">
      <span className="shrink-0 text-[10px] text-muted-foreground">{label}</span>
      <span className={cn('truncate text-right text-[11px]', mono && 'font-mono')}>
        {value ?? '—'}
      </span>
    </div>
  )
}

function CapacityBar({ pct }: { pct: number }) {
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 w-20 overflow-hidden rounded-full bg-muted">
        <div
          className={cn(
            'h-full',
            pct >= 90 ? 'bg-destructive' : pct >= 75 ? 'bg-amber-500' : 'bg-emerald-500',
          )}
          style={{ width: `${Math.min(100, pct)}%` }}
        />
      </div>
      <span className="text-[10px] tabular">{formatPercent(pct)}</span>
    </div>
  )
}

function Table({ headers, rows }: { headers: string[]; rows: React.ReactNode[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead className="bg-muted/40 text-left text-[10px] uppercase tracking-wider text-muted-foreground">
          <tr>
            {headers.map((header) => (
              <th key={header} className="whitespace-nowrap px-3 py-2 font-medium">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index} className="border-t">
              {row.map((cell, cellIndex) => (
                <td key={cellIndex} className="whitespace-nowrap px-3 py-2 tabular">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function EventList({ events }: { events: MachineDetail['recentEvents'] }) {
  if (!events.length)
    return (
      <EmptyState
        title="No events"
        description="Availability transitions and lifecycle events will appear here."
      />
    )
  return (
    <div className="space-y-1.5">
      {events.map((event) => (
        <div key={event.id} className="flex items-center gap-2 text-[11px]">
          <Badge variant="outline" className="font-mono">
            {event.type.replaceAll('_', ' ')}
          </Badge>
          <span className="text-muted-foreground">
            {event.fromStatus ? `${event.fromStatus} → ` : ''}
            {event.toStatus ?? '—'}
          </span>
          <span className="ml-auto text-[10px] text-muted-foreground">{formatDate(event.at)}</span>
        </div>
      ))}
    </div>
  )
}

function rowsFor(
  history: HistoryResponse,
  specs: Array<{
    key: string
    source: keyof Pick<
      HistoryResponse,
      'cpu' | 'memory' | 'storage' | 'diskRead' | 'diskWrite' | 'netRx' | 'netTx' | 'temperature'
    >
  }>,
) {
  const rows = new Map<number, Record<string, number | null>>()
  for (const spec of specs) {
    for (const point of history[spec.source] as ChartPoint[]) {
      const row = rows.get(point.t) ?? { t: point.t }
      row[spec.key] = point.avg ?? point.last ?? point.max ?? null
      rows.set(point.t, row)
    }
  }
  return [...rows.values()].sort((a, b) => (a.t ?? 0) - (b.t ?? 0))
}

function dedupeRows(rows: Array<Record<string, number | null>>) {
  const map = new Map<number, Record<string, number | null>>()
  for (const row of rows) if (typeof row.t === 'number') map.set(row.t, row)
  return [...map.values()].sort((a, b) => (a.t ?? 0) - (b.t ?? 0)).slice(-800)
}

function joinHardware(value: Record<string, unknown> | null | undefined) {
  if (!value) return '—'
  return Object.values(value).filter(Boolean).join(' · ') || '—'
}

void formatDuration
void formatUptime
void CircleXIcon
void AlertTriangleIcon
void ArrowDownIcon
void ArrowUpIcon
void SeverityBadge
