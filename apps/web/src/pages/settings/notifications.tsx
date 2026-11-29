import type { NotificationDestinationDTO } from '@monitoring/protocol'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createRoute } from '@tanstack/react-router'
import { BellIcon, PlusIcon, SendIcon, Trash2Icon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { api, queryKeys } from '@/lib/api'
import { rootRoute } from '@/routes/root'
import { SettingsTabs } from './settings-layout'

export const notificationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/notifications',
  component: NotificationsPage,
})

const TYPES = ['webhook', 'discord', 'telegram', 'smtp'] as const

function configFields(
  type: string,
): Array<{ key: string; label: string; placeholder?: string; secret?: boolean }> {
  if (type === 'discord')
    return [
      {
        key: 'webhookUrl',
        label: 'Discord webhook URL',
        placeholder: 'https://discord.com/api/webhooks/…',
        secret: true,
      },
    ]
  if (type === 'telegram')
    return [
      { key: 'botToken', label: 'Bot token', secret: true },
      { key: 'chatId', label: 'Chat ID' },
    ]
  if (type === 'smtp')
    return [
      { key: 'host', label: 'SMTP host' },
      { key: 'port', label: 'Port', placeholder: '587' },
      { key: 'username', label: 'Username' },
      { key: 'password', label: 'Password', secret: true },
      { key: 'from', label: 'From address' },
      { key: 'to', label: 'To address' },
    ]
  return [
    {
      key: 'url',
      label: 'Webhook URL',
      placeholder: 'https://example.com/hooks/monitoring',
      secret: true,
    },
  ]
}

function NotificationsPage() {
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: queryKeys.notifications,
    queryFn: () => api.get<NotificationDestinationDTO[]>('/notifications'),
  })
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [type, setType] = useState<string>('webhook')
  const [config, setConfig] = useState<Record<string, string>>({})
  const create = useMutation({
    mutationFn: () => api.post('/notifications', { name, type, enabled: true, config }),
    onSuccess: () => {
      setOpen(false)
      setName('')
      setConfig({})
      toast.success('Destination created')
      void queryClient.invalidateQueries({ queryKey: queryKeys.notifications })
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Create failed'),
  })
  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      api.patch(`/notifications/${id}`, { enabled }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.notifications }),
  })
  const test = useMutation({
    mutationFn: (id: string) =>
      api.post<{ ok: boolean; error?: string }>(`/notifications/${id}/test`, {}),
    onSuccess: (result) =>
      result.ok
        ? toast.success('Test notification delivered')
        : toast.error(result.error ?? 'Delivery failed'),
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Test failed'),
  })
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/notifications/${id}`),
    onSuccess: () => {
      toast.success('Destination removed')
      void queryClient.invalidateQueries({ queryKey: queryKeys.notifications })
    },
  })
  if (query.isLoading) return <LoadingState />
  if (query.error) return <ErrorState error={query.error} onRetry={() => query.refetch()} />
  return (
    <div>
      <PageHeader
        title="Notifications"
        description="Persistent notification jobs with bounded retries. Credentials are encrypted at rest and redacted from responses and logs."
        actions={
          <Button size="sm" onClick={() => setOpen(true)}>
            <PlusIcon /> Add destination
          </Button>
        }
      />
      <SettingsTabs active="notifications" />
      {!query.data?.length ? (
        <EmptyState
          title="No notification destinations"
          description="Add a webhook, Discord, Telegram or SMTP destination. All integrations are optional."
          icon={<BellIcon className="size-7" />}
          action={
            <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
              Add destination
            </Button>
          }
        />
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {query.data.map((destination) => (
            <Card key={destination.id}>
              <CardHeader className="flex-row items-start justify-between">
                <div>
                  <CardTitle className="text-sm">{destination.name}</CardTitle>
                  <div className="mt-1 flex gap-1">
                    <Badge variant="outline">{destination.type}</Badge>
                    <Badge variant={destination.enabled ? 'success' : 'secondary'}>
                      {destination.enabled ? 'enabled' : 'disabled'}
                    </Badge>
                  </div>
                </div>
                <Switch
                  checked={destination.enabled}
                  onCheckedChange={(enabled) => toggle.mutate({ id: destination.id, enabled })}
                />
              </CardHeader>
              <CardContent>
                <div className="mb-3 space-y-1 font-mono text-[10px] text-muted-foreground">
                  {Object.entries(destination.config).map(([key, value]) => (
                    <div key={key} className="truncate">
                      {key}: {String(value)}
                    </div>
                  ))}
                </div>
                <div className="flex gap-1">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => test.mutate(destination.id)}
                    disabled={test.isPending}
                  >
                    <SendIcon /> Test
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      confirm(`Delete ${destination.name}?`) && remove.mutate(destination.id)
                    }
                  >
                    <Trash2Icon /> Delete
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New notification destination</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <div>
              <Label>Name</Label>
              <Input
                className="mt-1 h-8"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div>
              <Label>Type</Label>
              <Select
                value={type}
                onValueChange={(next) => {
                  setType(next)
                  setConfig({})
                }}
              >
                <SelectTrigger className="mt-1 h-8">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TYPES.map((item) => (
                    <SelectItem key={item} value={item}>
                      {item}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {configFields(type).map((field) => (
              <div key={field.key}>
                <Label>{field.label}</Label>
                <Input
                  className="mt-1 h-8"
                  type={field.secret ? 'password' : 'text'}
                  placeholder={field.placeholder}
                  value={config[field.key] ?? ''}
                  onChange={(event) => setConfig({ ...config, [field.key]: event.target.value })}
                />
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={() => create.mutate()} disabled={!name || create.isPending}>
              Create
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
