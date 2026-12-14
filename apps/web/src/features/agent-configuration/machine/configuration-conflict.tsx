import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { DraftConflictDetail } from '../hooks/use-configuration-draft'
import { fieldLabel, formatValue } from '../shared'

function formatConflictValue(field: string, value: unknown): string {
  if (value && typeof value === 'object' && 'reset' in value) return 'Reset to inherited'
  if (field === 'profileId') {
    if (value === '__none__') return 'No profile (global defaults)'
    if (value === '__unchanged__') return 'Keep current profile'
    return String(value)
  }
  if (value === 'Unchanged') return 'Unchanged'
  if (value === undefined) return 'Inherited'
  return formatValue(field, value)
}

export function ConfigurationConflictNotice({
  conflicts,
  details,
  onReapply,
  onReloadLatest,
  busy = false,
}: {
  conflicts: string[]
  details: DraftConflictDetail[]
  onReapply: () => void
  onReloadLatest: () => void
  busy?: boolean
}) {
  const [expanded, setExpanded] = useState(true)
  if (conflicts.length === 0 && details.length === 0) return null
  const hasConflicts = conflicts.length > 0
  return (
    <div
      role="alert"
      className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm"
      data-testid="configuration-conflict-notice"
    >
      <div className="font-medium">
        This configuration changed while you were editing it. Your unsaved changes have been
        preserved.
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {hasConflicts
          ? `Conflicting field(s): ${conflicts.map((field) => fieldLabel(field)).join(', ')}. Preview and apply are paused until you explicitly reapply or reload; the server will also reject any stale preview.`
          : 'Your edits touch different fields from the server update. Explicitly reapply them to the latest version before generating a new preview.'}
      </p>
      {expanded && details.length > 0 && (
        <div className="mt-2 overflow-x-auto rounded border bg-background/60">
          <table className="w-full text-xs">
            <thead className="text-left text-muted-foreground">
              <tr>
                <th className="px-2 py-1">Field</th>
                <th className="px-2 py-1">Original baseline</th>
                <th className="px-2 py-1">Latest server</th>
                <th className="px-2 py-1">Your draft</th>
              </tr>
            </thead>
            <tbody>
              {details.map((detail) => (
                <tr key={detail.field} className="border-t">
                  <td className="px-2 py-1 font-medium">{fieldLabel(detail.field)}</td>
                  <td className="px-2 py-1">
                    {formatConflictValue(detail.field, detail.original)}
                  </td>
                  <td className="px-2 py-1">{formatConflictValue(detail.field, detail.latest)}</td>
                  <td className="px-2 py-1">{formatConflictValue(detail.field, detail.draft)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setExpanded((value) => !value)}
          disabled={busy}
        >
          {expanded ? 'Keep editing' : 'Review changes'}
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={onReloadLatest}
          disabled={busy}
          data-testid="conflict-reload-latest"
        >
          Discard draft &amp; reload latest
        </Button>
        <Button size="sm" onClick={onReapply} disabled={busy} data-testid="conflict-reapply">
          {hasConflicts
            ? 'Reapply my changes (use latest for conflicting fields)'
            : 'Reapply my changes to latest'}
        </Button>
      </div>
    </div>
  )
}
