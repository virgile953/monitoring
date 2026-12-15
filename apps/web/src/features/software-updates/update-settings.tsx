import type {
  ReleaseChannelSetting,
  SoftwareUpdateSettingsDTO,
  UpdateSettingsPatch,
} from '@monitoring/protocol'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { ErrorState, LoadingState } from '@/components/page'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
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
import { useSoftwareUpdateActions } from './mutations'

interface Draft {
  enabled: boolean
  offline: boolean
  activeSource: 'local' | 'http' | 'official'
  sourceUrl: string
  sourceName: string
  serverChannel: ReleaseChannelSetting
  agentChannel: ReleaseChannelSetting
  automaticChecks: boolean
  checkIntervalMinutes: number
  automaticDownload: boolean
  cacheRetention: number
}

const FIELD_LABELS: Record<keyof Draft, string> = {
  enabled: 'Update discovery enabled',
  offline: 'Offline mode',
  activeSource: 'Release source',
  sourceUrl: 'Source URL',
  sourceName: 'Source name',
  serverChannel: 'Server channel',
  agentChannel: 'Agent channel',
  automaticChecks: 'Automatic discovery',
  checkIntervalMinutes: 'Check interval (minutes)',
  automaticDownload: 'Automatic artifact downloads',
  cacheRetention: 'Cache retention',
}

function toDraft(settings: SoftwareUpdateSettingsDTO): Draft {
  return {
    enabled: settings.enabled,
    offline: settings.offline,
    activeSource: settings.activeSource,
    sourceUrl: settings.sourceUrl ?? '',
    sourceName: settings.sourceName,
    serverChannel: settings.serverChannel,
    agentChannel: settings.agentChannel,
    automaticChecks: settings.automaticChecks,
    checkIntervalMinutes: settings.checkIntervalMinutes,
    automaticDownload: settings.automaticDownload,
    cacheRetention: settings.cacheRetention,
  }
}

function sameDraft(a: Draft, b: Draft): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function timestamp(value: number | null): string {
  return value ? new Date(value).toLocaleString() : 'Never'
}

export function UpdateSettings({ isAdmin, demoMode }: { isAdmin: boolean; demoMode: boolean }) {
  const actions = useSoftwareUpdateActions()
  const query = useQuery({
    queryKey: queryKeys.softwareUpdates.settings,
    queryFn: () => api.get<SoftwareUpdateSettingsDTO>('/software-updates/settings'),
  })
  const [baseline, setBaseline] = useState<Draft | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [baselineVersion, setBaselineVersion] = useState(0)
  const [conflict, setConflict] = useState<{
    original: Draft
    latest: SoftwareUpdateSettingsDTO
    draft: Draft
  } | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const data = query.data
  useEffect(() => {
    if (!data) return
    if (!baseline || !draft) {
      const initial = toDraft(data)
      setBaseline(initial)
      setDraft(initial)
      setBaselineVersion(data.version)
      return
    }
    if (data.version === baselineVersion) return
    if (sameDraft(draft, baseline)) {
      const latest = toDraft(data)
      setBaseline(latest)
      setDraft(latest)
      setBaselineVersion(data.version)
    } else {
      setConflict((current) =>
        current && current.latest.version === data.version
          ? current
          : { original: baseline, latest: data, draft },
      )
    }
  }, [data, baseline, draft, baselineVersion])

  const dirty = Boolean(draft && baseline && !sameDraft(draft, baseline))
  const changedFields = useMemo(() => {
    if (!draft || !baseline) return []
    return (Object.keys(draft) as Array<keyof Draft>).filter((key) => draft[key] !== baseline[key])
  }, [draft, baseline])

  if (query.isLoading) return <LoadingState />
  if (query.error) return <ErrorState error={query.error} onRetry={() => query.refetch()} />
  if (!data || !draft || !baseline) return <LoadingState />

  const envLockedOffline = data.environmentOverrides.includes('UPDATE_OFFLINE')
  const envLockedSource = data.environmentOverrides.includes('UPDATE_SOURCE_URL')
  const update = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((current) => (current ? { ...current, [key]: value } : current))
    setSaveError(null)
  }

  async function save() {
    if (!data || !draft || !baseline) return
    setSaving(true)
    setSaveError(null)
    const patch: UpdateSettingsPatch = {
      expectedVersion: baselineVersion,
      enabled: draft.enabled,
      offline: draft.offline,
      activeSource: draft.activeSource,
      sourceUrl: draft.activeSource === 'http' ? draft.sourceUrl.trim() || null : null,
      sourceName: draft.sourceName,
      serverChannel: draft.serverChannel,
      agentChannel: draft.agentChannel,
      automaticChecks: draft.automaticChecks,
      checkIntervalMinutes: draft.checkIntervalMinutes,
      automaticDownload: draft.automaticDownload,
      cacheRetention: draft.cacheRetention,
    }
    try {
      await actions.saveSettings.mutateAsync(patch)
      setBaseline(draft)
      setBaselineVersion(baselineVersion + 1)
      setConflict(null)
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Could not save update settings')
    } finally {
      setSaving(false)
    }
  }

  function keepDraftApplyToLatest() {
    if (!conflict) return
    setBaselineVersion(conflict.latest.version)
    setBaseline(toDraft(conflict.latest))
    setConflict(null)
  }

  function reloadLatestDiscardDraft() {
    if (!conflict) return
    const latest = toDraft(conflict.latest)
    setBaseline(latest)
    setDraft(latest)
    setBaselineVersion(conflict.latest.version)
    setConflict(null)
    setSaveError(null)
  }

  return (
    <div className="space-y-3">
      {demoMode ? (
        <Alert>
          <AlertTitle>Demonstration mode</AlertTitle>
          <AlertDescription>
            Preferences are local-only and never contact a release source in demonstration mode.
          </AlertDescription>
        </Alert>
      ) : null}
      {!isAdmin ? (
        <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
          You have read-only access to update settings. An administrator with a fresh session can
          modify trusted source and channel preferences.
        </p>
      ) : null}
      {conflict ? (
        <div
          data-testid="software-update-settings-conflict"
          className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs"
        >
          <div className="font-medium">
            These update settings changed while you were editing them. Your unsaved draft has been
            preserved.
          </div>
          <div className="mt-2 overflow-x-auto rounded-md border bg-background">
            <table className="w-full text-[11px]">
              <thead className="bg-muted/40 text-left text-[10px] uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th className="px-2 py-1.5">Field</th>
                  <th className="px-2 py-1.5">Original saved</th>
                  <th className="px-2 py-1.5">Latest on server</th>
                  <th className="px-2 py-1.5">Your draft</th>
                </tr>
              </thead>
              <tbody>
                {(Object.keys(FIELD_LABELS) as Array<keyof Draft>)
                  .filter(
                    (key) =>
                      conflict.original[key] !== toDraft(conflict.latest)[key] ||
                      conflict.draft[key] !== conflict.original[key],
                  )
                  .map((key) => (
                    <tr key={key} className="border-t">
                      <td className="px-2 py-1.5">{FIELD_LABELS[key]}</td>
                      <td className="px-2 py-1.5 font-mono">
                        {String(conflict.original[key] || '—')}
                      </td>
                      <td className="px-2 py-1.5 font-mono">
                        {String(toDraft(conflict.latest)[key] || '—')}
                      </td>
                      <td className="px-2 py-1.5 font-mono">
                        {String(conflict.draft[key] || '—')}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={reloadLatestDiscardDraft}>
              Reload latest (discard draft)
            </Button>
            <Button size="sm" onClick={keepDraftApplyToLatest}>
              Reapply my draft to latest
            </Button>
          </div>
        </div>
      ) : null}
      {saveError ? (
        <Alert variant="destructive">
          <AlertTitle>Update settings were not saved</AlertTitle>
          <AlertDescription>{saveError}</AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader className="flex-row flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle className="text-sm">Update discovery and release sources</CardTitle>
            <CardDescription>
              Trusted signing keys remain operator-controlled through server environment variables
              and cannot be edited here. Changing preferences never starts a deployment.
            </CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="ghost"
              disabled={!dirty || saving}
              onClick={() => setDraft(baseline)}
            >
              Discard changes
            </Button>
            <Button
              size="sm"
              disabled={!isAdmin || !dirty || saving || conflict !== null}
              onClick={() => void save()}
            >
              {saving ? 'Saving…' : 'Save update settings'}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 p-3 pt-0">
          <div className="flex flex-wrap gap-1.5 text-[10px]">
            <Badge variant={data.trustedCatalogKeyConfigured ? 'success' : 'warning'}>
              {data.trustedCatalogKeyConfigured
                ? 'Trusted catalog verification key configured'
                : 'No trusted catalog verification key configured'}
            </Badge>
            <Badge variant={data.officialSourceAvailable ? 'secondary' : 'outline'}>
              {data.officialSourceAvailable
                ? 'Official source configured by operator'
                : 'Official release source unavailable — use an official build or configure OFFICIAL_RELEASE_SOURCE_URL and a trusted key'}
            </Badge>
            {data.environmentOverrides.map((name) => (
              <Badge key={name} variant="outline">
                Environment override: {name}
              </Badge>
            ))}
            <Badge variant="outline">
              Unattended installation disabled · See Server for deployment options
            </Badge>
            <Badge variant="outline">Automatic agent installation: disabled by default</Badge>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <ToggleField
              id="updates-enabled"
              label="Update discovery enabled"
              checked={draft.enabled}
              disabled={!isAdmin}
              onChange={(value) => update('enabled', value)}
            />
            <ToggleField
              id="updates-offline"
              label="Offline mode"
              description={
                envLockedOffline
                  ? 'Forced by UPDATE_OFFLINE environment configuration.'
                  : 'Never contact remote release sources; local artifacts and cached catalogs stay available.'
              }
              checked={draft.offline}
              disabled={!isAdmin || envLockedOffline}
              onChange={(value) => update('offline', value)}
            />
            <SelectField
              id="updates-active-source"
              label="Active release source"
              value={draft.activeSource}
              disabled={!isAdmin || envLockedSource}
              onValueChange={(value) => update('activeSource', value as Draft['activeSource'])}
              options={[
                { value: 'local', label: 'Local operator artifacts' },
                { value: 'http', label: 'Configured signed HTTP catalog' },
                {
                  value: 'official',
                  label: data.officialSourceAvailable
                    ? 'Official project release source'
                    : 'Official project source (not configured)',
                  disabled: !data.officialSourceAvailable,
                },
              ]}
            />
            <div>
              <Label htmlFor="updates-source-url" className="text-[11px]">
                Signed catalog URL
              </Label>
              <Input
                id="updates-source-url"
                className="mt-1 h-8 text-xs"
                placeholder="https://releases.example/catalog.json"
                value={draft.sourceUrl}
                disabled={!isAdmin || envLockedSource || draft.activeSource !== 'http'}
                onChange={(event) => update('sourceUrl', event.target.value)}
              />
              <p className="mt-1 text-[10px] text-muted-foreground">
                HTTPS is required in production. Catalog metadata must be signed by the
                operator-owned trusted key; URLs cannot embed credentials.
              </p>
            </div>
            <div className="md:col-span-2">
              <Label htmlFor="updates-source-name" className="text-[11px]">
                Source display name
              </Label>
              <Input
                id="updates-source-name"
                className="mt-1 h-8 text-xs"
                value={draft.sourceName}
                disabled={!isAdmin}
                onChange={(event) => update('sourceName', event.target.value)}
              />
            </div>
            <SelectField
              id="updates-server-channel"
              label="Server release channel"
              value={draft.serverChannel}
              disabled={!isAdmin}
              onValueChange={(value) => update('serverChannel', value as ReleaseChannelSetting)}
              options={[
                { value: 'stable', label: 'Stable (stable and legacy semantics preserved)' },
                { value: 'beta', label: 'Beta (explicit opt-in)' },
              ]}
            />
            <SelectField
              id="updates-agent-channel"
              label="Agent release channel"
              value={draft.agentChannel}
              disabled={!isAdmin}
              onValueChange={(value) => update('agentChannel', value as ReleaseChannelSetting)}
              options={[
                { value: 'stable', label: 'Stable (stable and legacy semantics preserved)' },
                { value: 'beta', label: 'Beta (explicit opt-in)' },
              ]}
            />
            <ToggleField
              id="updates-automatic-checks"
              label="Automatic update discovery"
              description="The server consolidates scheduled checks; browsers and agents do not contact the release source."
              checked={draft.automaticChecks}
              disabled={!isAdmin || draft.offline || draft.activeSource === 'local'}
              onChange={(value) => update('automaticChecks', value)}
            />
            <NumberField
              id="updates-check-interval"
              label="Discovery interval (minutes)"
              value={draft.checkIntervalMinutes}
              min={5}
              max={10_080}
              disabled={!isAdmin}
              onChange={(value) => update('checkIntervalMinutes', value)}
            />
            <ToggleField
              id="updates-automatic-download"
              label="Automatically download verified artifacts"
              description="Only artifacts whose catalog metadata and signature were verified are queued; checksum and size are still verified before promotion."
              checked={draft.automaticDownload}
              disabled={!isAdmin}
              onChange={(value) => update('automaticDownload', value)}
            />
            <NumberField
              id="updates-cache-retention"
              label="Cache retention (releases per component/architecture)"
              value={draft.cacheRetention}
              min={1}
              max={20}
              disabled={!isAdmin}
              onChange={(value) => update('cacheRetention', value)}
            />
          </div>

          <div className="grid gap-2 rounded-md border p-3 text-[11px] sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Last attempted check
              </div>
              <div>{timestamp(data.lastAttemptAt)}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Last successful check
              </div>
              <div>{timestamp(data.lastSuccessAt)}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Next scheduled check
              </div>
              <div>{timestamp(data.nextCheckAt)}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Effective source
              </div>
              <div>{data.effectiveSource}</div>
            </div>
            <div className="sm:col-span-2 lg:col-span-4">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Last error
              </div>
              <div className={data.lastError ? 'text-destructive' : 'text-muted-foreground'}>
                {data.lastError ?? 'None'}
              </div>
            </div>
          </div>
          {changedFields.length > 0 ? (
            <p className="text-[11px] text-muted-foreground">
              Unsaved draft fields: {changedFields.map((field) => FIELD_LABELS[field]).join(', ')}.
              Drafts survive ordinary query refreshes; concurrent server changes require an explicit
              conflict decision.
            </p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  )
}

function ToggleField({
  id,
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  id: string
  label: string
  description?: string
  checked: boolean
  disabled: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-md border p-3">
      <div>
        <Label htmlFor={id} className="text-[11px]">
          {label}
        </Label>
        {description ? (
          <p className="mt-0.5 text-[10px] text-muted-foreground">{description}</p>
        ) : null}
      </div>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
  )
}

function SelectField({
  id,
  label,
  value,
  disabled,
  onValueChange,
  options,
}: {
  id: string
  label: string
  value: string
  disabled: boolean
  onValueChange: (value: string) => void
  options: Array<{ value: string; label: string; disabled?: boolean }>
}) {
  return (
    <div>
      <Label htmlFor={id} className="text-[11px]">
        {label}
      </Label>
      <Select value={value} onValueChange={onValueChange} disabled={disabled}>
        <SelectTrigger id={id} className="mt-1 h-8 text-xs" aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value} disabled={option.disabled}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

function NumberField({
  id,
  label,
  value,
  min,
  max,
  disabled,
  onChange,
}: {
  id: string
  label: string
  value: number
  min: number
  max: number
  disabled: boolean
  onChange: (value: number) => void
}) {
  return (
    <div>
      <Label htmlFor={id} className="text-[11px]">
        {label}
      </Label>
      <Input
        id={id}
        type="number"
        min={min}
        max={max}
        className="mt-1 h-8 text-xs"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </div>
  )
}
