import type { SpeedtestServerDTO } from '@monitoring/protocol'
import { formatSpeedtestCapacity, speedtestServerLocation } from '@monitoring/protocol'
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CopyIcon,
  GripVerticalIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ServerIcon,
  Trash2Icon,
  WifiIcon,
} from 'lucide-react'
import { type DragEvent, useMemo, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
export function RegistryCard({
  servers,
  onAdd,
  onEdit,
  onDelete,
  onDuplicate,
  onToggle,
  onReorder,
  onRestore,
  onReset,
  onConnect,
  onResults,
}: {
  servers: SpeedtestServerDTO[]
  onAdd: () => void
  onEdit: (server: SpeedtestServerDTO) => void
  onDelete: (server: SpeedtestServerDTO) => void
  onDuplicate: (server: SpeedtestServerDTO) => void
  onToggle: (server: SpeedtestServerDTO) => void
  onReorder: (ids: string[]) => void
  onRestore: () => void
  onReset: () => void
  onConnect: (server: SpeedtestServerDTO) => void
  onResults: (server: SpeedtestServerDTO) => void
}) {
  const [country, setCountry] = useState('all')
  const [transport, setTransport] = useState('all')
  const [minBandwidth, setMinBandwidth] = useState('')
  const [enabled, setEnabled] = useState('all')
  const [dragged, setDragged] = useState<string | null>(null)

  const countries = useMemo(
    () => [...new Set(servers.map((server) => server.country))].sort(),
    [servers],
  )
  const filtered = servers.filter((server) => {
    if (country !== 'all' && server.country !== country) return false
    if (transport !== 'all' && !server.transports.includes(transport as 'tcp' | 'udp')) return false
    if (minBandwidth && (server.capacityMbps ?? 0) < Number(minBandwidth) * 1000) return false
    if (enabled !== 'all' && server.enabled !== (enabled === 'enabled')) return false
    return true
  })

  function drop(event: DragEvent<HTMLTableRowElement>, targetId: string) {
    event.preventDefault()
    if (!dragged || dragged === targetId) return
    const ids = servers.map((server) => server.id)
    const from = ids.indexOf(dragged)
    const to = ids.indexOf(targetId)
    if (from < 0 || to < 0) return
    ids.splice(from, 1)
    ids.splice(to, 0, dragged)
    setDragged(null)
    onReorder(ids)
  }

  function move(id: string, direction: -1 | 1) {
    const ids = servers.map((server) => server.id)
    const index = ids.indexOf(id)
    const target = index + direction
    if (index < 0 || target < 0 || target >= ids.length) return
    ids.splice(index, 1)
    ids.splice(target, 0, id)
    onReorder(ids)
  }

  return (
    <Card className="mt-3">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-2 pb-2">
        <div>
          <CardTitle className="flex items-center gap-1.5 text-sm">
            <ServerIcon className="size-4" /> External server registry
          </CardTitle>
          <CardDescription>
            Admin-managed iperf3 servers. Priority and drag/drop order drive automatic selection;
            advertised capacity is informational only.
          </CardDescription>
        </div>
        <div className="flex flex-wrap gap-1">
          <Button size="sm" variant="outline" onClick={onRestore}>
            <RotateCcwIcon /> Restore built-ins
          </Button>
          <Button size="sm" variant="outline" onClick={onReset}>
            <RefreshCwIcon /> Reset registry
          </Button>
          <Button size="sm" onClick={onAdd}>
            <PlusIcon /> Add server
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-2 p-3 pt-0">
        <div className="flex flex-wrap gap-2">
          <Select value={country} onValueChange={setCountry}>
            <SelectTrigger size="sm">
              <SelectValue placeholder="Country" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All countries</SelectItem>
              {countries.map((value) => (
                <SelectItem key={value} value={value}>
                  {value}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={transport} onValueChange={setTransport}>
            <SelectTrigger size="sm">
              <SelectValue placeholder="Protocol" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All protocols</SelectItem>
              <SelectItem value="tcp">TCP</SelectItem>
              <SelectItem value="udp">UDP</SelectItem>
            </SelectContent>
          </Select>
          <Select value={enabled} onValueChange={setEnabled}>
            <SelectTrigger size="sm">
              <SelectValue placeholder="Status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              <SelectItem value="enabled">Enabled</SelectItem>
              <SelectItem value="disabled">Disabled</SelectItem>
            </SelectContent>
          </Select>
          <Input
            className="h-8 w-40 text-xs"
            placeholder="Min Gbps"
            type="number"
            min={0}
            value={minBandwidth}
            onChange={(event) => setMinBandwidth(event.target.value)}
          />
        </div>
        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-8" />
                <TableHead>#</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Hostname</TableHead>
                <TableHead>Ports</TableHead>
                <TableHead>Provider</TableHead>
                <TableHead>Location</TableHead>
                <TableHead>Advertised</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Enabled</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((server) => (
                <TableRow
                  key={server.id}
                  draggable
                  onDragStart={() => setDragged(server.id)}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => drop(event, server.id)}
                >
                  <TableCell className="cursor-grab text-muted-foreground">
                    <GripVerticalIcon className="size-3.5" />
                  </TableCell>
                  <TableCell className="tabular">{server.priority}</TableCell>
                  <TableCell>
                    <div className="font-medium">{server.name}</div>
                    <div className="text-[10px] text-muted-foreground">
                      {server.classification} {server.builtin ? '· built-in' : ''}
                    </div>
                  </TableCell>
                  <TableCell className="font-mono text-[10px]">{server.host}</TableCell>
                  <TableCell
                    className="max-w-36 truncate font-mono text-[10px]"
                    title={server.portExpression}
                  >
                    {server.portExpression}
                    <span className="ml-1 text-muted-foreground">({server.ports.length})</span>
                  </TableCell>
                  <TableCell>
                    <div className="text-[9px] text-muted-foreground">{server.provider}</div>
                    <div className="flex gap-1">
                      {server.transports.map((value) => (
                        <Badge key={value} variant="outline">
                          {value.toUpperCase()}
                        </Badge>
                      ))}
                    </div>
                  </TableCell>
                  <TableCell className="text-[10px]">{speedtestServerLocation(server)}</TableCell>
                  <TableCell className="tabular text-[10px]">
                    {formatSpeedtestCapacity(server.capacityMbps)}
                  </TableCell>
                  <TableCell>
                    <Badge variant={server.enabled ? 'success' : 'outline'}>
                      {server.enabled ? 'enabled' : 'disabled'}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Switch checked={server.enabled} onCheckedChange={() => onToggle(server)} />
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-0.5">
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title="Move up"
                        onClick={() => move(server.id, -1)}
                      >
                        <ArrowUpIcon />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title="Move down"
                        onClick={() => move(server.id, 1)}
                      >
                        <ArrowDownIcon />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title="Test connectivity"
                        onClick={() => onConnect(server)}
                      >
                        <WifiIcon />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title="Recent results"
                        onClick={() => onResults(server)}
                      >
                        <RefreshCwIcon />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title="Duplicate"
                        onClick={() => onDuplicate(server)}
                      >
                        <CopyIcon />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title="Edit"
                        onClick={() => onEdit(server)}
                      >
                        <PencilIcon />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title="Delete"
                        onClick={() => onDelete(server)}
                      >
                        <Trash2Icon />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {!filtered.length ? (
            <p className="p-3 text-xs text-muted-foreground">No server matches these filters.</p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  )
}
