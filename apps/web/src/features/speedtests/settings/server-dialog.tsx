import type { SpeedtestServerInput } from '@monitoring/protocol'
import {
  parsePortExpression,
  SPEEDTEST_SERVER_CLASSIFICATIONS,
  SPEEDTEST_SERVER_IP_VERSIONS,
  SPEEDTEST_TRANSPORTS,
} from '@monitoring/protocol'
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
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Field } from '@/features/speedtests/settings-fields'
export function ServerDialog({
  value,
  editing,
  maxExpandedPorts,
  pending,
  onChange,
  onClose,
  onSave,
}: {
  value: SpeedtestServerInput | null
  editing: boolean
  maxExpandedPorts: number
  pending: boolean
  onChange: (value: SpeedtestServerInput | null) => void
  onClose: () => void
  onSave: (value: SpeedtestServerInput) => void
}) {
  if (!value) return null
  const parsed = parsePortExpression(value.portExpression, maxExpandedPorts)
  const valid =
    value.id.trim().length > 0 &&
    value.name.trim().length > 0 &&
    value.host.trim().length > 0 &&
    parsed.valid &&
    value.transports.length > 0 &&
    (!value.transports.includes('udp') || Boolean(value.maxBitrateMbps)) &&
    value.ipVersions.length > 0 &&
    value.directions.length > 0
  const update = <K extends keyof SpeedtestServerInput>(key: K, next: SpeedtestServerInput[K]) =>
    onChange({ ...value, [key]: next })

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editing ? 'Edit server' : 'Add server'}</DialogTitle>
          <DialogDescription>
            Only external iperf3 servers are registered. Unknown capabilities must stay blank rather
            than being assumed unlimited.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Stable id">
            <Input
              data-testid="server-form-id"
              value={value.id}
              disabled={editing}
              placeholder="my-server"
              onChange={(event) => update('id', event.target.value)}
            />
          </Field>
          <Field label="Display name">
            <Input
              data-testid="server-form-name"
              value={value.name}
              onChange={(event) => update('name', event.target.value)}
            />
          </Field>
          <Field label="Hostname / IP">
            <Input
              data-testid="server-form-host"
              value={value.host}
              onChange={(event) => update('host', event.target.value)}
            />
          </Field>
          <Field
            label="Port expression"
            hint={parsed.valid ? `${parsed.count} valid ports` : (parsed.error ?? undefined)}
          >
            <Input
              data-testid="server-form-ports"
              value={value.portExpression}
              onChange={(event) => update('portExpression', event.target.value)}
            />
          </Field>
          <div className="space-y-1">
            <Label className="text-[11px]">Transports</Label>
            <div className="flex gap-2">
              {SPEEDTEST_TRANSPORTS.map((transport) => (
                <label
                  key={transport}
                  className="flex items-center gap-1 rounded border px-2 py-1 text-xs"
                >
                  <input
                    type="checkbox"
                    checked={value.transports.includes(transport)}
                    onChange={(event) =>
                      update(
                        'transports',
                        event.target.checked
                          ? [...value.transports, transport]
                          : value.transports.filter((entry) => entry !== transport),
                      )
                    }
                  />
                  {transport.toUpperCase()}
                </label>
              ))}
            </div>
          </div>
          <div className="space-y-1">
            <Label className="text-[11px]">IP versions</Label>
            <div className="flex gap-2">
              {SPEEDTEST_SERVER_IP_VERSIONS.map((version) => (
                <label
                  key={version}
                  className="flex items-center gap-1 rounded border px-2 py-1 text-xs"
                >
                  <input
                    type="checkbox"
                    checked={value.ipVersions.includes(version)}
                    onChange={(event) =>
                      update(
                        'ipVersions',
                        event.target.checked
                          ? [...value.ipVersions, version]
                          : value.ipVersions.filter((entry) => entry !== version),
                      )
                    }
                  />
                  IPv{version}
                </label>
              ))}
            </div>
          </div>
          <div className="space-y-1">
            <Label className="text-[11px]">Directions</Label>
            <div className="flex gap-2">
              {(['download', 'upload'] as const).map((direction) => (
                <label
                  key={direction}
                  className="flex items-center gap-1 rounded border px-2 py-1 text-xs"
                >
                  <input
                    type="checkbox"
                    checked={value.directions.includes(direction)}
                    onChange={(event) =>
                      update(
                        'directions',
                        event.target.checked
                          ? [...value.directions, direction]
                          : value.directions.filter((entry) => entry !== direction),
                      )
                    }
                  />
                  {direction}
                </label>
              ))}
            </div>
          </div>
          <Field label="Country code">
            <Input
              value={value.country}
              maxLength={2}
              onChange={(event) => update('country', event.target.value.toUpperCase())}
            />
          </Field>
          <Field label="City">
            <Input
              value={value.city ?? ''}
              onChange={(event) => update('city', event.target.value || null)}
            />
          </Field>
          <Field label="Region">
            <Input
              value={value.region ?? ''}
              onChange={(event) => update('region', event.target.value || null)}
            />
          </Field>
          <Field label="Advertised capacity (Mbps)" hint="Blank means unknown, not unlimited.">
            <Input
              type="number"
              value={value.capacityMbps ?? ''}
              onChange={(event) =>
                update(
                  'capacityMbps',
                  event.target.value === '' ? null : Number(event.target.value),
                )
              }
            />
          </Field>
          <Field label="Max duration (s)" hint="Blank means unknown; global limits still apply.">
            <Input
              type="number"
              value={value.maxDurationSeconds ?? ''}
              onChange={(event) =>
                update(
                  'maxDurationSeconds',
                  event.target.value === '' ? null : Number(event.target.value),
                )
              }
            />
          </Field>
          <Field label="Max streams" hint="Blank means unknown; global limits still apply.">
            <Input
              type="number"
              value={value.maxStreams ?? ''}
              onChange={(event) =>
                update('maxStreams', event.target.value === '' ? null : Number(event.target.value))
              }
            />
          </Field>
          <Field label="Max bitrate (Mbps)" hint="Required for UDP servers.">
            <Input
              type="number"
              value={value.maxBitrateMbps ?? ''}
              onChange={(event) =>
                update(
                  'maxBitrateMbps',
                  event.target.value === '' ? null : Number(event.target.value),
                )
              }
            />
          </Field>
          <Field label="Priority">
            <Input
              type="number"
              value={value.priority}
              onChange={(event) => update('priority', Number(event.target.value))}
            />
          </Field>
          <Field label="Classification">
            <Select
              value={value.classification}
              onValueChange={(next) =>
                update('classification', next as SpeedtestServerInput['classification'])
              }
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SPEEDTEST_SERVER_CLASSIFICATIONS.map((classification) => (
                  <SelectItem key={classification} value={classification}>
                    {classification}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Documentation URL">
            <Input
              value={value.documentationUrl ?? ''}
              onChange={(event) => update('documentationUrl', event.target.value || null)}
            />
          </Field>
          <div className="space-y-1 sm:col-span-2">
            <Label className="text-[11px]">Notes</Label>
            <Textarea
              className="min-h-16 text-xs"
              value={value.notes ?? ''}
              onChange={(event) => update('notes', event.target.value || null)}
            />
          </div>
          <div className="flex items-center justify-between rounded-md border px-3 py-2 sm:col-span-2">
            <span className="text-xs">Enabled</span>
            <Switch
              checked={value.enabled}
              onCheckedChange={(checked) => update('enabled', checked)}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="sm"
            data-testid="server-form-save"
            disabled={!valid || pending}
            onClick={() => onSave(value)}
          >
            {pending ? 'Saving…' : 'Save server'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
