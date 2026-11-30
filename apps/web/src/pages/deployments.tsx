import type {
  EnrollmentTokenDTO,
  MachineSummary,
  ProvisioningJobDTO,
  ProvisioningOptionsDTO,
} from '@monitoring/protocol'
import {
  AVAILABILITY_POLICIES,
  CATEGORY_LABELS,
  formatDate,
  formatRelativeTime,
  MACHINE_CATEGORIES,
} from '@monitoring/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createRoute } from '@tanstack/react-router'
import {
  CheckCircle2Icon,
  CircleIcon,
  CopyIcon,
  KeyRoundIcon,
  Loader2Icon,
  ScanLineIcon,
  ServerIcon,
  TerminalIcon,
  XCircleIcon,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { HostKeyList } from '@/components/host-key-list'
import { EmptyState, ErrorState, LoadingState, PageHeader } from '@/components/page'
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  api,
  type EnrollmentTokenCreated,
  type HostKey,
  type InstallInfo,
  type MachineListResponse,
  queryKeys,
  type ScannedHostKey,
} from '@/lib/api'
import { copyText } from '@/lib/utils'
import { rootRoute } from '@/routes/root'

export const deploymentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/deployments',
  component: DeploymentsPage,
})

function DeploymentsPage() {
  return (
    <div>
      <PageHeader
        title="Agent deployments"
        description="Manual enrollment and automated SSH provisioning. Agents connect outbound; no inbound listener is opened."
      />
      <Tabs defaultValue="manual">
        <TabsList>
          <TabsTrigger value="manual">Manual enrollment</TabsTrigger>
          <TabsTrigger value="ssh">SSH provisioning</TabsTrigger>
          <TabsTrigger value="jobs">Jobs & host keys</TabsTrigger>
        </TabsList>
        <TabsContent value="manual" className="mt-3">
          <ManualInstall />
        </TabsContent>
        <TabsContent value="ssh" className="mt-3">
          <SshProvisioning />
        </TabsContent>
        <TabsContent value="jobs" className="mt-3">
          <JobsAndKeys />
        </TabsContent>
      </Tabs>
    </div>
  )
}

function ManualInstall() {
  const queryClient = useQueryClient()
  const info = useQuery({
    queryKey: ['install-info'],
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
          <Button size="sm" onClick={() => setDialog(true)}>
            <KeyRoundIcon /> New token
          </Button>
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

const CUSTOM_PROVISION_HOST = '__custom_provision_host__'

const initialForm = {
  displayName: '',
  host: '',
  port: '22',
  username: '',
  credentialRef: '',
  provider: '',
  category: 'cloud-vps',
  availabilityPolicy: 'always-online',
  tags: '',
  notes: '',
}

function SshProvisioning() {
  const queryClient = useQueryClient()
  const [form, setForm] = useState(initialForm)
  const [customHost, setCustomHost] = useState(false)
  const [hostKeys, setHostKeys] = useState<HostKey[]>([])
  const [selected, setSelected] = useState<HostKey | null>(null)
  const [dialog, setDialog] = useState(false)
  const [jobId, setJobId] = useState<string | null>(null)
  const options = useQuery({
    queryKey: queryKeys.provisioningOptions,
    queryFn: () => api.get<ProvisioningOptionsDTO>('/provisioning/options'),
  })
  const configuredHosts = options.data?.hosts ?? []
  const hostOptions =
    form.host && !configuredHosts.some((item) => item.value === form.host)
      ? [
          {
            value: form.host,
            label: `${form.host} (current value, not in allowlist)`,
            kind: 'hostname' as const,
          },
          ...configuredHosts,
        ]
      : configuredHosts
  const credentials = options.data?.credentials ?? []
  const credentialOptions =
    form.credentialRef && !credentials.includes(form.credentialRef)
      ? [form.credentialRef, ...credentials]
      : credentials
  const existingKeys = useQuery({
    queryKey: queryKeys.hostKeys,
    queryFn: () => api.get<HostKey[]>('/provisioning/host-keys'),
  })

  useEffect(() => {
    if (!form.credentialRef && credentials.length === 1) {
      setForm((current) => ({ ...current, credentialRef: credentials[0] ?? '' }))
    }
  }, [form.credentialRef, credentials])

  const scan = useMutation({
    mutationFn: async () => {
      const host = form.host.trim()
      const port = Number(form.port)
      const keys = await api.post<ScannedHostKey[]>('/provisioning/host-keys/scan', { host, port })
      return { host, port, keys }
    },
    onSuccess: ({ host, port, keys }) => {
      setHostKeys(
        keys.map((key) => ({
          ...key,
          host,
          port,
          status:
            existingKeys.data?.find(
              (item) => item.host === host && item.port === port && item.keyType === key.keyType,
            )?.status ?? 'pending',
          approvedAt: null,
        })),
      )
      setSelected(null)
      queryClient.invalidateQueries({ queryKey: queryKeys.hostKeys })
      toast.success(`${keys.length} host key(s) found — verify the fingerprint before approving.`)
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Host scan failed'),
  })
  const approve = useMutation({
    mutationFn: (key: HostKey) =>
      api.post('/provisioning/host-keys/approve', {
        host: key.host,
        port: key.port,
        keyType: key.keyType,
      }),
    onSuccess: (_, key) => {
      setHostKeys((keys) =>
        keys.map((item) =>
          item.keyType === key.keyType ? { ...item, status: 'approved' as const } : item,
        ),
      )
      setSelected((current) =>
        current?.keyType === key.keyType ? { ...current, status: 'approved' as const } : current,
      )
      queryClient.invalidateQueries({ queryKey: queryKeys.hostKeys })
      toast.success('Host key approved')
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Approval failed'),
  })
  const create = useMutation({
    mutationFn: () =>
      api.post<ProvisioningJobDTO>('/provisioning/jobs', {
        displayName: form.displayName.trim(),
        host: form.host.trim(),
        port: Number(form.port),
        username: form.username.trim(),
        credentialRef: form.credentialRef.trim(),
        hostKeyFingerprint: selected?.fingerprint,
        provider: form.provider.trim() || null,
        category: form.category,
        availabilityPolicy: form.availabilityPolicy,
        tags: form.tags
          .split(',')
          .map((tag) => tag.trim())
          .filter(Boolean),
        notes: form.notes.trim() || null,
      }),
    onSuccess: (job) => {
      setJobId(job.id)
      setDialog(false)
      queryClient.invalidateQueries({ queryKey: queryKeys.provisioningJobs })
      toast.success('Provisioning job queued')
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Could not queue job'),
  })
  const job = useQuery({
    queryKey: ['provisioning-job', jobId],
    queryFn: () => api.get<ProvisioningJobDTO>(`/provisioning/jobs/${jobId}`),
    enabled: !!jobId,
    refetchInterval: jobId ? 3000 : false,
  })

  const field = (key: keyof typeof form, value: string) =>
    setForm((current) => ({ ...current, [key]: value }))
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Provision a machine over SSH</CardTitle>
          <CardDescription>
            Queues a persistent job for the restricted provisioner. The server process never
            performs SSH itself.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          {!dialog ? (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div className="col-span-2 grid gap-1">
                  <Label>Display name</Label>
                  <Input
                    value={form.displayName}
                    onChange={(event) => field('displayName', event.target.value)}
                    placeholder="ovh-prod-1"
                  />
                </div>
                <div className="grid gap-1">
                  <Label>SSH host</Label>
                  <Select
                    value={customHost ? CUSTOM_PROVISION_HOST : form.host}
                    onValueChange={(value) => {
                      setHostKeys([])
                      setSelected(null)
                      if (value === CUSTOM_PROVISION_HOST) {
                        setCustomHost(true)
                        field('host', '')
                        return
                      }
                      setCustomHost(false)
                      field('host', value)
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Select an allowlisted target" />
                    </SelectTrigger>
                    <SelectContent>
                      {hostOptions.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                      <SelectItem value={CUSTOM_PROVISION_HOST}>Other hostname or IP…</SelectItem>
                    </SelectContent>
                  </Select>
                  {customHost ? (
                    <Input
                      value={form.host}
                      onChange={(event) => {
                        field('host', event.target.value)
                        setHostKeys([])
                        setSelected(null)
                      }}
                      placeholder="new-machine.tail5fdf84.ts.net"
                      aria-label="Custom SSH host"
                    />
                  ) : null}
                  {options.data?.wildcards.length ? (
                    <p className="text-[10px] text-muted-foreground">
                      Custom hosts must match an allowed pattern:{' '}
                      <span className="font-mono">{options.data.wildcards.join(', ')}</span>
                    </p>
                  ) : null}
                  {options.data && !hostOptions.length ? (
                    <p className="text-[10px] text-destructive">
                      No SSH targets are allowlisted on the server.
                    </p>
                  ) : null}
                </div>
                <div className="grid gap-1">
                  <Label>Port</Label>
                  <Input
                    value={form.port}
                    onChange={(event) => field('port', event.target.value)}
                  />
                </div>
                <div className="grid gap-1">
                  <Label>Username</Label>
                  <Input
                    value={form.username}
                    onChange={(event) => field('username', event.target.value)}
                    placeholder="deploy"
                  />
                </div>
                <div className="grid gap-1">
                  <Label>Private key file</Label>
                  <Select
                    value={form.credentialRef}
                    onValueChange={(value) => field('credentialRef', value)}
                    disabled={!credentialOptions.length}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="No provisioning keys installed" />
                    </SelectTrigger>
                    <SelectContent>
                      {credentialOptions.map((ref) => (
                        <SelectItem key={ref} value={ref}>
                          {ref}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-[10px] text-muted-foreground">
                    Private key filename, not a key type.
                  </p>
                  {options.data && !credentialOptions.length ? (
                    <p className="text-[10px] text-destructive">
                      No key files found in the provisioning key directory.
                    </p>
                  ) : null}
                </div>
                <div className="grid gap-1">
                  <Label>Provider</Label>
                  <Input
                    value={form.provider}
                    onChange={(event) => field('provider', event.target.value)}
                    placeholder="OVH"
                  />
                </div>
                <div className="grid gap-1">
                  <Label>Category</Label>
                  <Select value={form.category} onValueChange={(value) => field('category', value)}>
                    <SelectTrigger>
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
                <div className="grid gap-1">
                  <Label>Availability</Label>
                  <Select
                    value={form.availabilityPolicy}
                    onValueChange={(value) => field('availabilityPolicy', value)}
                  >
                    <SelectTrigger>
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
                <div className="grid gap-1">
                  <Label>Tags</Label>
                  <Input
                    value={form.tags}
                    onChange={(event) => field('tags', event.target.value)}
                    placeholder="prod, ovh"
                  />
                </div>
              </div>
              <Button
                variant="outline"
                disabled={!form.host || !form.credentialRef || scan.isPending}
                onClick={() => scan.mutate()}
              >
                {scan.isPending ? <Loader2Icon className="animate-spin" /> : <ScanLineIcon />} Scan
                host key
              </Button>
              {hostKeys.length ? (
                <HostKeyList
                  keys={hostKeys}
                  selectedKeyType={selected?.keyType}
                  approving={approve.isPending}
                  onApprove={(key) => approve.mutate(key as HostKey)}
                  onSelect={(key) => setSelected(key as HostKey)}
                />
              ) : null}
              {selected ? (
                <div className="rounded-md border border-emerald-500/30 p-2 text-[11px]">
                  Selected approved fingerprint:{' '}
                  <code className="break-all">{selected.fingerprint}</code>
                </div>
              ) : null}
              <Button
                disabled={
                  selected?.status !== 'approved' ||
                  !form.displayName ||
                  !form.username ||
                  !form.credentialRef ||
                  create.isPending
                }
                onClick={() => setDialog(true)}
              >
                <ServerIcon /> Review and queue
              </Button>
            </>
          ) : null}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Provisioning status</CardTitle>
          <CardDescription>
            Success is reported only after authenticated telemetry arrives.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!jobId ? (
            <EmptyState
              title="No job selected"
              description="Queue a provisioning job to follow its steps here."
              icon={<TerminalIcon className="size-7" />}
            />
          ) : job.isLoading ? (
            <LoadingState />
          ) : job.data ? (
            <JobDetail job={job.data} />
          ) : (
            <ErrorState error={job.error} />
          )}
        </CardContent>
      </Card>
      <Dialog open={dialog} onOpenChange={setDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Queue provisioning job</DialogTitle>
            <DialogDescription>
              This will install a signed agent, systemd unit and enrollment configuration on{' '}
              {form.host} as {form.username}. The job is audited and idempotent.
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-md bg-muted/40 p-3 text-[11px]">
            <div className="font-medium">{form.displayName}</div>
            <div>
              {form.username}@{form.host}:{form.port} · credential {form.credentialRef}
            </div>
            <div className="mt-1 break-all text-muted-foreground">{selected?.fingerprint}</div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(false)}>
              Cancel
            </Button>
            <Button disabled={create.isPending} onClick={() => create.mutate()}>
              {create.isPending ? <Loader2Icon className="animate-spin" /> : null}Queue job
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function JobsAndKeys() {
  const queryClient = useQueryClient()
  const jobs = useQuery({
    queryKey: queryKeys.provisioningJobs,
    queryFn: () => api.get<ProvisioningJobDTO[]>('/provisioning/jobs'),
    refetchInterval: 4000,
  })
  const keys = useQuery({
    queryKey: queryKeys.hostKeys,
    queryFn: () => api.get<HostKey[]>('/provisioning/host-keys'),
  })
  const approve = useMutation({
    mutationFn: (key: HostKey) =>
      api.post('/provisioning/host-keys/approve', {
        host: key.host,
        port: key.port,
        keyType: key.keyType,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.hostKeys }),
  })
  const cancel = useMutation({
    mutationFn: (id: string) => api.post(`/provisioning/jobs/${id}/cancel`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.provisioningJobs }),
  })
  return (
    <div className="space-y-3">
      <Card>
        <CardHeader>
          <CardTitle>Provisioning jobs</CardTitle>
          <CardDescription>
            Persistent, retryable and auditable. Jobs require the separate provisioner process.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {jobs.error ? (
            <ErrorState error={jobs.error} onRetry={() => jobs.refetch()} />
          ) : !jobs.data?.length ? (
            <EmptyState title="No provisioning jobs" />
          ) : (
            <div className="space-y-2">
              {jobs.data.map((job) => (
                <div key={job.id} className="rounded-md border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="text-xs font-medium">{job.machineName ?? job.type}</span>
                      <span className="ml-2 font-mono text-[10px] text-muted-foreground">
                        {job.host}:{job.port}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <JobStatus status={job.status} />
                      {!['completed', 'failed', 'cancelled'].includes(job.status) ? (
                        <Button size="sm" variant="ghost" onClick={() => cancel.mutate(job.id)}>
                          Cancel
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  <div className="mt-2">
                    <JobSteps job={job} compact />
                  </div>
                  {job.error ? (
                    <p className="mt-2 text-[11px] text-destructive">{job.error}</p>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>SSH host keys</CardTitle>
          <CardDescription>
            Unknown fingerprints never auto-approve. Verify out of band before approving.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!keys.data?.length ? (
            <EmptyState
              title="No host keys scanned"
              description="Scan a host from the SSH provisioning tab."
            />
          ) : (
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-xs">
                <thead className="bg-muted/40 text-left text-[10px] uppercase text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2">Host</th>
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2">Fingerprint</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {keys.data.map((key) => (
                    <tr key={`${key.host}:${key.port}:${key.keyType}`} className="border-t">
                      <td className="px-3 py-2 font-mono">
                        {key.host}:{key.port}
                      </td>
                      <td className="px-3 py-2">{key.keyType}</td>
                      <td className="max-w-72 break-all px-3 py-2 font-mono text-[10px] text-muted-foreground">
                        {key.fingerprint}
                      </td>
                      <td className="px-3 py-2">
                        <Badge variant={key.status === 'approved' ? 'success' : 'warning'}>
                          {key.status}
                        </Badge>
                      </td>
                      <td className="px-3 py-2">
                        {key.status === 'pending' ? (
                          <Button size="sm" variant="outline" onClick={() => approve.mutate(key)}>
                            Approve
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

function JobDetail({ job }: { job: ProvisioningJobDTO }) {
  return (
    <div>
      <div className="mb-3 flex items-center justify-between">
        <div className="text-xs font-medium">
          {job.machineName ?? job.type} · attempt {job.attempt}
        </div>
        <JobStatus status={job.status} />
      </div>
      <JobSteps job={job} />
      {job.error ? (
        <p className="mt-3 rounded bg-destructive/10 p-2 text-[11px] text-destructive">
          {job.error}
        </p>
      ) : null}
      <div className="mt-3 text-[10px] text-muted-foreground">
        Queued {formatDate(job.createdAt)} ·{' '}
        {job.finishedAt ? `finished ${formatDate(job.finishedAt)}` : 'in progress'}
      </div>
    </div>
  )
}

function JobSteps({ job, compact = false }: { job: ProvisioningJobDTO; compact?: boolean }) {
  return (
    <ol className={compact ? 'flex flex-wrap gap-x-3 gap-y-1' : 'space-y-2'}>
      {job.steps.map((step) => (
        <li key={step.key} className="flex items-start gap-2 text-[11px]">
          {step.status === 'completed' ? (
            <CheckCircle2Icon className="mt-0.5 size-3 text-emerald-500" />
          ) : step.status === 'failed' ? (
            <XCircleIcon className="mt-0.5 size-3 text-destructive" />
          ) : step.status === 'running' ? (
            <Loader2Icon className="mt-0.5 size-3 animate-spin text-amber-500" />
          ) : (
            <CircleIcon className="mt-0.5 size-3 text-muted-foreground/40" />
          )}
          <div>
            <div className={step.status === 'pending' ? 'text-muted-foreground' : ''}>
              {step.label}
            </div>
            {!compact && step.detail ? (
              <div className="text-[10px] text-muted-foreground">{step.detail}</div>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  )
}

function JobStatus({ status }: { status: string }) {
  const variant =
    status === 'completed'
      ? 'success'
      : status === 'failed'
        ? 'destructive'
        : status === 'running'
          ? 'warning'
          : 'secondary'
  return (
    <Badge variant={variant} className="capitalize">
      {status}
    </Badge>
  )
}
