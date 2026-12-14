import type {
  AgentConfigurationCatalogDTO,
  AgentConfigurationPreviewDTO,
  AgentConfigurationProfileDTO,
  MonitoringConfigPatch,
  ProfileDeletionImpactDTO,
} from '@monitoring/protocol'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CopyIcon, PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { EmptyState, ErrorState, LoadingState, PageHeader } from '@/components/page'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { api, queryKeys } from '@/lib/api'
import { useSessionQuery } from '@/lib/session'
import { SettingsTabs } from '@/pages/settings/settings-layout'
import { AgentConfigurationNav, ViewerNotice } from './nav'
import { PreviewMachineList, PreviewSummary } from './preview'
import { type SettingsDraft, SettingsEditor } from './settings-editor'
import {
  errorMessage,
  formatTimestamp,
  isConflict,
  type NormalizedPreview,
  normalizePreviewResponse,
} from './shared'

interface ProfilesResponse {
  profiles: AgentConfigurationProfileDTO[]
}

interface ProfileUpdateResult {
  profile: AgentConfigurationProfileDTO
}

export function ProfilesPage() {
  const queryClient = useQueryClient()
  const session = useSessionQuery()
  const isAdmin = session.data?.user.role === 'admin'
  const [editingId, setEditingId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [draft, setDraft] = useState<SettingsDraft>({ settings: {}, resetFields: [] })
  const [baseline, setBaseline] = useState<MonitoringConfigPatch>({})
  const [preview, setPreview] = useState<NormalizedPreview | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [formConflict, setFormConflict] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<ProfileDeletionImpactDTO | null>(null)
  const [deleteStrategy, setDeleteStrategy] = useState<'reassign' | 'global' | 'keep-as-overrides'>(
    'global',
  )
  const [reassignTo, setReassignTo] = useState<string>('')

  const catalog = useQuery({
    queryKey: queryKeys.agentConfiguration.catalog,
    queryFn: () => api.get<AgentConfigurationCatalogDTO>('/agent-configuration/catalog'),
  })
  const profiles = useQuery({
    queryKey: queryKeys.agentConfiguration.profiles,
    queryFn: () => api.get<ProfilesResponse>('/agent-configuration/profiles'),
  })

  const selected = useMemo(
    () => profiles.data?.profiles.find((profile) => profile.id === editingId) ?? null,
    [profiles.data, editingId],
  )
  const editorOpen = creating || selected !== null

  function resetForm() {
    setCreating(false)
    setEditingId(null)
    setName('')
    setDescription('')
    setBaseline({})
    setDraft({ settings: {}, resetFields: [] })
    setPreview(null)
    setFormError(null)
    setFormConflict(false)
  }

  function startCreate(templateSettings?: MonitoringConfigPatch, templateName = '') {
    setCreating(true)
    setEditingId(null)
    setName(templateName)
    setDescription('')
    setBaseline({})
    setDraft({ settings: templateSettings ? { ...templateSettings } : {}, resetFields: [] })
    setPreview(null)
    setFormError(null)
    setFormConflict(false)
  }

  function startEdit(profile: AgentConfigurationProfileDTO) {
    setCreating(false)
    setEditingId(profile.id)
    setName(profile.name)
    setDescription(profile.description)
    setBaseline(profile.settings)
    setDraft({ settings: {}, resetFields: [] })
    setPreview(null)
    setFormError(null)
    setFormConflict(false)
  }

  function updateDraft(next: SettingsDraft) {
    setDraft(next)
    setPreview(null)
    setFormError(null)
    setFormConflict(false)
  }

  function reloadBaseline() {
    void profiles.refetch().then((result) => {
      const fresh = result.data?.profiles.find((profile) => profile.id === editingId)
      if (fresh) {
        setBaseline(fresh.settings)
        toast.info(
          'Latest profile loaded. Your draft changes were kept; preview again to review them.',
        )
      }
    })
  }

  const previewMutation = useMutation({
    mutationFn: async () => {
      const body = {
        name: name.trim(),
        description: description.trim(),
        settings: draft.settings,
        resetFields: draft.resetFields,
      }
      const path =
        creating || !editingId
          ? '/agent-configuration/profiles/preview'
          : `/agent-configuration/profiles/${editingId}/preview`
      const response = await api.post<AgentConfigurationPreviewDTO>(path, body)
      return normalizePreviewResponse(response)
    },
    onSuccess: (result) => {
      setPreview(result)
      setFormError(null)
      setFormConflict(false)
    },
    onError: (error) => {
      setFormError(errorMessage(error))
      setFormConflict(isConflict(error))
    },
  })

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!name.trim()) throw new Error('Profile name is required')
      if (!preview) throw new Error('Preview the profile before saving')
      if (creating || !selected) {
        return api.post<AgentConfigurationProfileDTO>('/agent-configuration/profiles', {
          name: name.trim(),
          description: description.trim(),
          settings: draft.settings,
        })
      }
      const response = await api.patch<ProfileUpdateResult>(
        `/agent-configuration/profiles/${selected.id}`,
        {
          name: name.trim(),
          description: description.trim(),
          settings: draft.settings,
          resetFields: draft.resetFields,
          expectedVersion: selected.version,
          previewFingerprint: preview.fingerprint,
          reason: 'Dashboard profile update',
        },
      )
      return response.profile
    },
    onSuccess: (profile) => {
      toast.success(creating ? 'Profile created' : 'Profile saved')
      void queryClient.invalidateQueries({ queryKey: queryKeys.agentConfiguration.all })
      setCreating(false)
      setEditingId(profile.id)
      setName(profile.name)
      setDescription(profile.description)
      setBaseline(profile.settings)
      setDraft({ settings: {}, resetFields: [] })
      setPreview(null)
      setFormError(null)
      setFormConflict(false)
    },
    onError: (error) => {
      setFormError(errorMessage(error))
      setFormConflict(isConflict(error))
    },
  })

  const duplicateMutation = useMutation({
    mutationFn: (profile: AgentConfigurationProfileDTO) =>
      api.post<AgentConfigurationProfileDTO>(
        `/agent-configuration/profiles/${profile.id}/duplicate`,
        {},
      ),
    onSuccess: (profile) => {
      toast.success(`Created “${profile.name}”`)
      void queryClient.invalidateQueries({ queryKey: queryKeys.agentConfiguration.all })
      startEdit(profile)
    },
    onError: (error) => toast.error(errorMessage(error)),
  })

  const impactMutation = useMutation({
    mutationFn: (profile: AgentConfigurationProfileDTO) =>
      api.get<ProfileDeletionImpactDTO>(
        `/agent-configuration/profiles/${profile.id}/deletion-impact`,
      ),
    onSuccess: (impact) => {
      setDeleteTarget(impact)
      setDeleteStrategy('global')
      setReassignTo(profiles.data?.profiles.find((item) => item.id !== impact.profile.id)?.id ?? '')
    },
    onError: (error) => toast.error(errorMessage(error)),
  })

  const deleteMutation = useMutation({
    mutationFn: async () => {
      if (!deleteTarget) throw new Error('No profile selected')
      const body: Record<string, unknown> = {
        strategy: deleteTarget.assignedCount > 0 ? deleteStrategy : undefined,
        expectedVersion: deleteTarget.profile.version,
      }
      if (deleteStrategy === 'reassign' && deleteTarget.assignedCount > 0) {
        if (!reassignTo) throw new Error('Choose a target profile')
        body.targetProfileId = reassignTo
      }
      return api.delete<{
        deleted: boolean
        summary?: { reassigned: number; changed: number; unchanged: number }
      }>(`/agent-configuration/profiles/${deleteTarget.profile.id}`, body)
    },
    onSuccess: (result) => {
      const summary = result.summary
      toast.success(
        summary
          ? `Profile deleted (${summary.changed} machine revision(s), ${summary.reassigned} reassigned)`
          : 'Profile deleted',
      )
      if (deleteTarget?.profile.id === editingId) resetForm()
      setDeleteTarget(null)
      void queryClient.invalidateQueries({ queryKey: queryKeys.agentConfiguration.all })
    },
    onError: (error) => toast.error(errorMessage(error)),
  })

  if (catalog.isLoading || profiles.isLoading) return <LoadingState />
  if (catalog.error) return <ErrorState error={catalog.error} onRetry={() => catalog.refetch()} />
  if (profiles.error)
    return <ErrorState error={profiles.error} onRetry={() => profiles.refetch()} />

  const catalogData = catalog.data as AgentConfigurationCatalogDTO
  const list = profiles.data?.profiles ?? []

  return (
    <div>
      <PageHeader
        title="Agent configuration"
        description="Reusable monitoring profiles. Each centrally managed machine inherits the built-in defaults, then global defaults, then its single assigned profile, then machine overrides."
        actions={
          <Button size="sm" disabled={!isAdmin} onClick={() => startCreate()}>
            <PlusIcon /> New profile
          </Button>
        }
      />
      <SettingsTabs active="agent-configuration" />
      <AgentConfigurationNav active="profiles" />
      <ViewerNotice isAdmin={isAdmin} />

      {!editorOpen && list.length === 0 && (
        <EmptyState
          title="No profiles yet"
          description="Create a profile from scratch or start from a validated template. Templates are never assigned automatically."
          action={
            <Button size="sm" disabled={!isAdmin} onClick={() => startCreate()}>
              <PlusIcon /> New profile
            </Button>
          }
        />
      )}

      {!editorOpen && list.length > 0 && (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {list.map((profile) => (
            <Card key={profile.id}>
              <CardHeader className="pb-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <CardTitle className="text-sm">{profile.name}</CardTitle>
                    <CardDescription className="mt-1 line-clamp-2">
                      {profile.description || 'No description'}
                    </CardDescription>
                  </div>
                  <Badge variant={profile.inUseCount > 0 ? 'default' : 'secondary'}>
                    {profile.inUseCount} machine{profile.inUseCount === 1 ? '' : 's'}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="text-[11px] text-muted-foreground">
                  Version {profile.version} · Updated {formatTimestamp(profile.updatedAt)}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!isAdmin}
                    onClick={() => startEdit(profile)}
                  >
                    <PencilIcon /> Edit
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!isAdmin || duplicateMutation.isPending}
                    onClick={() => duplicateMutation.mutate(profile)}
                  >
                    <CopyIcon /> Duplicate
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!isAdmin || impactMutation.isPending}
                    onClick={() => impactMutation.mutate(profile)}
                  >
                    <Trash2Icon /> Delete
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {deleteTarget && (
        <Card className="mt-4 border-destructive/40">
          <CardHeader>
            <CardTitle className="text-sm">Delete profile “{deleteTarget.profile.name}”?</CardTitle>
            <CardDescription>
              {deleteTarget.assignedCount === 0
                ? 'This profile is not assigned to any machine.'
                : `Assigned to ${deleteTarget.assignedCount} machine${deleteTarget.assignedCount === 1 ? '' : 's'}. Choose how those machines should resolve their configuration.`}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {deleteTarget.machines.length > 0 && (
              <div className="flex flex-wrap gap-1.5 text-xs">
                {deleteTarget.machines.map((machine) => (
                  <Badge key={machine.id} variant="secondary">
                    {machine.displayName || machine.hostname || machine.id} · {machine.mode}
                  </Badge>
                ))}
              </div>
            )}
            {deleteTarget.assignedCount > 0 && (
              <div className="space-y-2 text-xs">
                {(
                  [
                    ['global', 'Return assigned machines to global defaults'],
                    ['keep-as-overrides', 'Keep this profile’s settings as machine overrides'],
                    ['reassign', 'Reassign machines to another profile'],
                  ] as const
                ).map(([value, label]) => (
                  <label key={value} className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="delete-strategy"
                      checked={deleteStrategy === value}
                      onChange={() => setDeleteStrategy(value)}
                    />
                    {label}
                  </label>
                ))}
                {deleteStrategy === 'reassign' && (
                  <select
                    className="h-8 w-full rounded-md border bg-background px-2 text-xs"
                    value={reassignTo}
                    onChange={(event) => setReassignTo(event.target.value)}
                  >
                    <option value="">Choose target profile…</option>
                    {list
                      .filter((item) => item.id !== deleteTarget.profile.id)
                      .map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                  </select>
                )}
              </div>
            )}
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="destructive"
                disabled={!isAdmin || deleteMutation.isPending}
                onClick={() => deleteMutation.mutate()}
              >
                {deleteMutation.isPending ? 'Deleting…' : 'Delete profile'}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setDeleteTarget(null)}>
                Cancel
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {editorOpen && (
        <div className="space-y-3">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <CardTitle className="text-sm">
                    {creating ? 'New profile' : `Edit “${selected?.name ?? ''}”`}
                  </CardTitle>
                  <CardDescription>
                    Omitted fields inherit built-in and global defaults. Arrays replace inherited
                    values; explicit empty lists stay empty.
                  </CardDescription>
                </div>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" onClick={resetForm}>
                    Back
                  </Button>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-3 md:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="profile-name">Name</Label>
                  <Input
                    id="profile-name"
                    value={name}
                    disabled={!isAdmin}
                    maxLength={80}
                    onChange={(event) => {
                      setName(event.target.value)
                      setPreview(null)
                    }}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="profile-description">Description</Label>
                  <Input
                    id="profile-description"
                    value={description}
                    disabled={!isAdmin}
                    maxLength={500}
                    onChange={(event) => {
                      setDescription(event.target.value)
                      setPreview(null)
                    }}
                  />
                </div>
              </div>

              {creating && catalogData.templates.length > 0 && (
                <div>
                  <div className="mb-1.5 text-xs font-medium">Start from a template (optional)</div>
                  <div className="flex flex-wrap gap-2">
                    {catalogData.templates.map((template) => (
                      <Button
                        key={template.id}
                        size="sm"
                        variant="outline"
                        disabled={!isAdmin}
                        title={template.description}
                        onClick={() => startCreate(template.settings, template.name)}
                      >
                        {template.name}
                      </Button>
                    ))}
                  </div>
                </div>
              )}

              <SettingsEditor
                catalog={catalogData}
                baseline={baseline}
                value={draft}
                onChange={updateDraft}
                disabled={!isAdmin}
              />

              {formError && (
                <div className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
                  {formError}
                  {formConflict && (
                    <Button size="sm" variant="outline" className="ml-2" onClick={reloadBaseline}>
                      Reload latest version
                    </Button>
                  )}
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!isAdmin || previewMutation.isPending}
                  onClick={() => previewMutation.mutate()}
                >
                  {previewMutation.isPending ? 'Reviewing…' : 'Review impact'}
                </Button>
                <Button
                  size="sm"
                  disabled={!isAdmin || !preview || saveMutation.isPending}
                  onClick={() => saveMutation.mutate()}
                >
                  {saveMutation.isPending ? 'Saving…' : 'Save profile'}
                </Button>
                <Button size="sm" variant="ghost" onClick={resetForm}>
                  Discard
                </Button>
              </div>
            </CardContent>
          </Card>

          {preview && (
            <Card>
              <CardHeader>
                <CardTitle className="text-sm">
                  {creating ? 'Impact preview' : 'Profile impact preview'}
                </CardTitle>
                <CardDescription>
                  Server-authoritative preview. Saved profiles create revisions only for machines
                  whose effective configuration changes. Metadata-only edits never restart agents.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <PreviewSummary summary={preview.summary} />
                {preview.machines.length > 0 && (
                  <PreviewMachineList machines={preview.machines} catalog={catalogData} />
                )}
              </CardContent>
            </Card>
          )}
        </div>
      )}
    </div>
  )
}

export type { AgentConfigurationPreviewDTO }
