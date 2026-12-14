import type { AgentConfigurationCatalogDTO } from '@monitoring/protocol'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { MachinePreviewCard, PreviewSummary } from '../preview'
import { formatTimestamp } from '../shared'
import type { PreviewEnvelope } from './types'

export function ConfigurationPreviewDialog({
  preview,
  catalog,
  isAdmin,
  applyPending,
  onClose,
  onApply,
}: {
  preview: PreviewEnvelope | null
  catalog?: AgentConfigurationCatalogDTO
  isAdmin: boolean
  applyPending: boolean
  onClose: () => void
  onApply: () => void
}) {
  const previewConfig = preview?.preview ?? null
  return (
    <Dialog open={preview !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Review configuration change</DialogTitle>
          <DialogDescription>
            The preview is server-authoritative and expires at{' '}
            {preview ? formatTimestamp(preview.expiresAt) : '—'}. Applying uses the preview
            fingerprint to reject stale or expired reviews; your draft is preserved if a conflict
            occurs.
          </DialogDescription>
        </DialogHeader>
        {previewConfig && catalog && (
          <div className="space-y-3">
            <PreviewSummary
              summary={{
                total: 1,
                changed: previewConfig.changed ? 1 : 0,
                unchanged: previewConfig.changed ? 0 : 1,
                invalid: previewConfig.validationIssues.length > 0 ? 1 : 0,
                offline: previewConfig.online ? 0 : 1,
                unsupported: previewConfig.unsupported ? 1 : 0,
                locallyRestricted: previewConfig.locallyRestricted ? 1 : 0,
              }}
            />
            <MachinePreviewCard preview={previewConfig} catalog={catalog} />
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={
              !isAdmin ||
              !preview ||
              !previewConfig ||
              previewConfig.validationIssues.length > 0 ||
              applyPending
            }
            onClick={onApply}
          >
            {applyPending ? 'Applying…' : 'Confirm and apply'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
