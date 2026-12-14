import type { AgentConfigurationCatalogDTO, MachineConfigurationDTO } from '@monitoring/protocol'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { formatDurationMs, StatusBadge } from '../shared'
import { ConfigChangeList } from './configuration-change-list'

export function DesiredAppliedCards({
  data,
  catalog,
}: {
  data: MachineConfigurationDTO
  catalog?: AgentConfigurationCatalogDTO
}) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Desired configuration</CardTitle>
          <CardDescription>
            Deterministic inheritance: built-in defaults → global defaults → profile → machine
            overrides → local constraints. Arrays replace, omitted fields inherit.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {data.ownership === 'managed' ? (
            <>
              <div>
                <div className="mb-1 text-xs font-medium text-muted-foreground">
                  Enabled collectors
                </div>
                <div className="flex flex-wrap gap-1">
                  {data.resolvedConfig.enabledCollectors.length === 0 ? (
                    <span className="text-xs text-muted-foreground">None</span>
                  ) : (
                    data.resolvedConfig.enabledCollectors.map((id) => (
                      <Badge key={id} variant="secondary">
                        {catalog?.collectors.find((item) => item.id === id)?.displayName ?? id}
                      </Badge>
                    ))
                  )}
                </div>
              </div>
              <div className="grid gap-1 sm:grid-cols-2">
                {catalog?.intervalSettings.map((setting) => (
                  <div key={setting.key} className="flex justify-between gap-2 text-xs">
                    <span className="text-muted-foreground">{setting.displayName}</span>
                    <span className="font-mono">
                      {formatDurationMs(
                        (data.resolvedConfig.intervals as Record<string, number>)[setting.key],
                      )}
                    </span>
                  </div>
                ))}
              </div>
              <div className="text-xs text-muted-foreground">
                Monitored services: {data.resolvedConfig.monitoredServices.join(', ') || 'none'} ·
                Accounting interfaces:{' '}
                {data.resolvedConfig.accountingInterfaces.join(', ') || 'none'}
              </div>
              <div className="text-xs text-muted-foreground">
                Heartbeat grace: configured {data.availability.configuredUnreachableAfterSeconds}s
                unreachable / {data.availability.configuredOfflineAfterSeconds}s offline; effective{' '}
                {data.availability.effectiveUnreachableAfterSeconds}s /{' '}
                {data.availability.effectiveOfflineAfterSeconds}s with{' '}
                {formatDurationMs(data.availability.heartbeatIntervalMs)} heartbeat.
              </div>
            </>
          ) : (
            <p className="text-xs text-muted-foreground">
              Centralized configuration is inactive. The agent applies its separate local
              configuration; centralized profiles and overrides are retained only when managed.
            </p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Applied configuration</CardTitle>
          <CardDescription>
            Agent-reported state is read-only. Applied configuration comes from a truthful
            acknowledgment, not merely from a WebSocket send.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={data.deliveryStatus} />
            {data.appliedStatus && <Badge variant="outline">ack: {data.appliedStatus}</Badge>}
            {data.appliedReasonCode && (
              <span className="text-xs text-muted-foreground">
                reason <code>{data.appliedReasonCode}</code>
              </span>
            )}
          </div>
          {data.appliedLimitations.length > 0 && (
            <div className="rounded border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
              <div className="font-medium">Local constraints applied</div>
              <ul className="mt-1 list-disc pl-4">
                {data.appliedLimitations.map((item, index) => (
                  <li key={`${item.code}-${item.collector ?? item.field ?? index}`}>
                    <code>{item.code}</code>
                    {item.collector ? ` · ${item.collector}` : ''}
                    {item.field ? ` · ${item.field}` : ''}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div>
            <div className="mb-1 text-xs font-medium text-muted-foreground">
              Differences from desired
            </div>
            <ConfigChangeList changes={data.changesFromApplied} catalog={catalog} />
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
