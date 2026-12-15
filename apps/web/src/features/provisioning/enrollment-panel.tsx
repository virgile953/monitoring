import type { EnrollmentTokenDTO, MachineSummary } from '@monitoring/protocol'
import { formatRelativeTime } from '@monitoring/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CopyIcon, KeyRoundIcon, Loader2Icon, TerminalIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { RackyBrand } from '@/components/branding/racky-brand'
import { EmptyState, ErrorState, LoadingState } from '@/components/page'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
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
import {
  api,
  type EnrollmentTokenCreated,
  type InstallInfo,
  type MachineListResponse,
  queryKeys,
} from '@/lib/api'
import { copyText } from '@/lib/utils'

export function ManualInstall() {
  const queryClient = useQueryClient()
  const info = useQuery({
    queryKey: queryKeys.installInfo,
    queryFn: () => api.get<InstallInfo>('/agents/install-info'),
  })
  const tokens = useQuery({
    queryKey: queryKeys.tokens,
    queryFn: () => api.get<EnrollmentTokenDTO[]>('/enrollment-tokens'),
  })
  const machines = useQuery({
    queryKey: queryKeys.machines,
    queryFn: () => api.get<MachineListResponse>('/machines'),
  })
  const [created, setCreated] = useState<
    (EnrollmentTokenCreated & { installCommand: string }) | null
  >(null)
  const [label, setLabel] = useState('')
  const [ttl, setTtl] = useState('3600')
  const [autoApprove, setAutoApprove] = useState(false)
  const [kind, setKind] = useState<'enroll' | 'recover'>('enroll')
  const [machineId, setMachineId] = useState('')
  const [dialog, setDialog] = useState(false)

  const create = useMutation({
    mutationFn: async () => {
      const body = {
        label: label || 'Manual enrollment',
        ttlSeconds: Number(ttl),
        autoApprove,
        kind,
        ...(kind === 'recover' ? { machineId } : {}),
      }
      const token = await api.post<EnrollmentTokenCreated>('/enrollment-tokens', body)
      const base = info.data?.appUrl ?? window.location.origin
      return {
        ...token,
        installCommand: `curl -fsSL '${base}/install.sh?token=${token.token}' | sudo sh`,
      }
    },
    onSuccess: (token) => {
      setCreated(token)
      setDialog(false)
      setLabel('')
      queryClient.invalidateQueries({ queryKey: queryKeys.tokens })
    },
    onError: (error) =>
      toast.error(error instanceof Error ? error.message : 'Could not create token'),
  })
  const revoke = useMutation({
    mutationFn: (id: string) => api.delete(`/enrollment-tokens/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.tokens }),
  })

  if (info.isLoading) return <LoadingState />
  if (info.error) return <ErrorState error={info.error} onRetry={() => info.refetch()} />

  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <Card>
        <CardHeader className="flex-row items-start justify-between">
          <div>
            <CardTitle>Enrollment token</CardTitle>
            <CardDescription>
              Short-lived, single-use token. Use a recovery token to re-enroll an existing machine
              identity.
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <RackyBrand
              size={38}
              status={create.isPending ? 'checking' : 'idle'}
              reaction={create.isSuccess ? 'success' : create.isError ? 'failure' : null}
              reactionKey={create.submittedAt}
              label={
                create.isPending
                  ? 'Racky is creating an enrollment token'
                  : 'Racky enrollment assistant'
              }
            />
            <Button size="sm" onClick={() => setDialog(true)}>
              <KeyRoundIcon /> New token
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-2">
          {created ? (
            <div className="rounded-md border border-emerald-500/30 bg-emerald-500/5 p-3">
              <div className="mb-1 flex items-center justify-between gap-2">
                <div className="text-xs font-medium">Token created — shown once</div>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => copyText(created.token).then(() => toast.success('Token copied'))}
                >
                  <CopyIcon />
                </Button>
              </div>
              <code className="block break-all rounded bg-muted px-2 py-1 font-mono text-[10px]">
                {created.token}
              </code>
              <div className="mt-2 text-[11px] font-medium">Install command</div>
              <div className="flex items-start gap-2">
                <code className="flex-1 break-all rounded bg-muted px-2 py-1 font-mono text-[10px]">
                  {created.installCommand}
                </code>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() =>
                    copyText(created.installCommand).then(() => toast.success('Command copied'))
                  }
                >
                  <CopyIcon />
                </Button>
              </div>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              Create a token to generate a one-line installer for a machine you can access directly.
              The token expires automatically and is invalidated after use.
            </p>
          )}
          <div className="rounded-md border bg-muted/20 p-3 text-[11px] leading-relaxed text-muted-foreground">
            <TerminalIcon className="mr-1 inline size-3" />
            Install command placeholder from server:{' '}
            <code className="break-all">{info.data?.installCommand}</code>
          </div>
          <div className="space-y-1">
            <div className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
              Uninstall
            </div>
            <code className="block break-all rounded bg-muted px-2 py-1 font-mono text-[10px]">
              {info.data?.uninstallCommand}
            </code>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Active tokens</CardTitle>
          <CardDescription>
            Tokens remain visible until expiry. Revoke any unused or exposed token.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!tokens.data?.length ? (
            <EmptyState
              title="No enrollment tokens"
              description="Create one to enroll a machine."
            />
          ) : (
            <div className="divide-y rounded-md border">
              {tokens.data.map((token) => (
                <div
                  key={token.id}
                  className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                >
                  <div>
                    <div className="font-medium">{token.label}</div>
                    <div className="font-mono text-[10px] text-muted-foreground">
                      {token.prefix}… · expires {formatRelativeTime(token.expiresAt)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge
                      variant={
                        token.usedAt
                          ? 'secondary'
                          : Date.now() > token.expiresAt
                            ? 'outline'
                            : 'success'
                      }
                    >
                      {token.usedAt ? 'used' : Date.now() > token.expiresAt ? 'expired' : 'active'}
                    </Badge>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={!!token.usedAt}
                      onClick={() => revoke.mutate(token.id)}
                    >
                      Revoke
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
      <Dialog open={dialog} onOpenChange={setDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create enrollment token</DialogTitle>
            <DialogDescription>
              Tokens are stored hashed and can only be viewed once.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="grid gap-1">
              <Label>Label</Label>
              <Input
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                placeholder="e.g. workstation reinstall"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1">
                <Label>Lifetime</Label>
                <Select value={ttl} onValueChange={setTtl}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="900">15 minutes</SelectItem>
                    <SelectItem value="3600">1 hour</SelectItem>
                    <SelectItem value="21600">6 hours</SelectItem>
                    <SelectItem value="86400">24 hours</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1">
                <Label>Kind</Label>
                <Select
                  value={kind}
                  onValueChange={(value) => setKind(value as 'enroll' | 'recover')}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="enroll">New enrollment</SelectItem>
                    <SelectItem value="recover">Identity recovery</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            {kind === 'recover' ? (
              <div className="grid gap-1">
                <Label>Existing machine</Label>
                <Select value={machineId} onValueChange={setMachineId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select the machine to re-enroll" />
                  </SelectTrigger>
                  <SelectContent>
                    {(machines.data?.machines ?? []).map((machine: MachineSummary) => (
                      <SelectItem key={machine.id} value={machine.id}>
                        {machine.displayName} · {machine.hostname}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-[11px] text-muted-foreground">
                  Recovery rotates this machine's credential while preserving its identity and
                  history.
                </p>
              </div>
            ) : null}
            <div className="flex items-center justify-between rounded-md border p-3 text-xs">
              <span>
                <span className="font-medium">Auto-approve</span>
                <div className="text-muted-foreground">
                  Skip the pending review. Only use for a machine you control.
                </div>
              </span>
              <Switch
                aria-label="Auto-approve enrollment"
                checked={autoApprove}
                onCheckedChange={setAutoApprove}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(false)}>
              Cancel
            </Button>
            <Button
              disabled={create.isPending || (kind === 'recover' && !machineId)}
              onClick={() => create.mutate()}
            >
              {create.isPending ? <Loader2Icon className="animate-spin" /> : null}Create token
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
