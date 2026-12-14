import type { AgentConfigurationCatalogDTO, ConfigFieldChangeDTO } from '@monitoring/protocol'
import { changeSummary, fieldLabel } from '../shared'

export function ConfigChangeList({
  changes,
  catalog,
}: {
  changes: ConfigFieldChangeDTO[]
  catalog?: AgentConfigurationCatalogDTO
}) {
  if (changes.length === 0) {
    return <p className="text-xs text-muted-foreground">No effective configuration differences.</p>
  }
  return (
    <ul className="space-y-1 text-xs">
      {changes.map((change) => (
        <li key={change.field} className="rounded border px-2 py-1">
          <span className="font-medium">{fieldLabel(change.field, catalog)}</span>{' '}
          <span className="text-muted-foreground">{changeSummary(change)}</span>
        </li>
      ))}
    </ul>
  )
}
