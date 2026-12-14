import type { BulkConfigurationApplyDTO, BulkConfigurationPreviewDTO } from '@monitoring/protocol'
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from 'sonner'
import { api, queryKeys } from '@/lib/api'
import { type BulkActionKind, toBulkAction } from '../overview/overview-utils'

export function useBulkConfiguration({
  selectedIds,
  onApplied,
}: {
  selectedIds: string[]
  onApplied: (result: BulkConfigurationApplyDTO) => void
}) {
  const queryClient = useQueryClient()
  const [actionKind, setActionKindState] = useState<BulkActionKind>('set-mode-managed')
  const [actionProfileId, setActionProfileIdState] = useState('')
  const [reason, setReasonState] = useState('')
  const [preview, setPreview] = useState<BulkConfigurationPreviewDTO | null>(null)
  const [previewReason, setPreviewReason] = useState('')
  const [applied, setApplied] = useState<BulkConfigurationApplyDTO | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)

  function invalidatePreview() {
    setPreview(null)
    setApplied(null)
  }

  function setActionKind(value: BulkActionKind) {
    setActionKindState(value)
    invalidatePreview()
  }

  function setActionProfileId(value: string) {
    setActionProfileIdState(value)
    invalidatePreview()
  }

  function setReason(value: string) {
    setReasonState(value)
  }

  async function previewBulk() {
    if (selectedIds.length === 0) return
    if (actionKind === 'assign-profile' && !actionProfileId) {
      setError(new Error('Choose a profile to assign.'))
      return
    }
    setBusy(true)
    setError(null)
    setApplied(null)
    try {
      const action = toBulkAction(actionKind, actionProfileId, reason)
      const result = await api.post<BulkConfigurationPreviewDTO>(
        '/agent-configuration/bulk/preview',
        {
          machineIds: selectedIds,
          action,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        },
      )
      setPreview(result)
      setPreviewReason(reason.trim())
    } catch (caught) {
      setPreview(null)
      setError(caught)
    } finally {
      setBusy(false)
    }
  }

  async function applyBulk() {
    if (!preview) return
    setBusy(true)
    setError(null)
    try {
      // Apply exactly what was previewed: action, targets and reason are
      // snapshotted in the preview response/context, not read from live form
      // state that may have changed after confirmation opened.
      const result = await api.post<BulkConfigurationApplyDTO>('/agent-configuration/bulk/apply', {
        machineIds: preview.machineIds,
        action: preview.action,
        previewFingerprint: preview.fingerprint,
        ...(previewReason ? { reason: previewReason } : {}),
      })
      setApplied(result)
      setPreview(null)
      onApplied(result)
      void queryClient.invalidateQueries({ queryKey: queryKeys.agentConfiguration.all })
      if (result.summary.errors > 0 || result.summary.skipped > 0) {
        toast.message('Bulk action partially completed', {
          description: `${result.summary.changed} changed, ${result.summary.unchanged} unchanged, ${result.summary.skipped} skipped, ${result.summary.errors} failed.`,
        })
      } else if (result.summary.changed > 0) {
        toast.success(
          `Updated ${result.summary.changed} machine${result.summary.changed === 1 ? '' : 's'}`,
        )
      } else {
        toast.message('No machines needed changes')
      }
    } catch (caught) {
      setError(caught)
    } finally {
      setBusy(false)
    }
  }

  function clearResults() {
    setPreview(null)
    setApplied(null)
    setError(null)
  }

  return {
    actionKind,
    setActionKind,
    actionProfileId,
    setActionProfileId,
    reason,
    setReason,
    preview,
    applied,
    busy,
    error,
    setError,
    previewBulk,
    applyBulk,
    clearResults,
  }
}
