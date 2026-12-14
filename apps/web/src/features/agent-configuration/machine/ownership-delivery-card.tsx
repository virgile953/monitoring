import type { MachineConfigurationDTO } from '@monitoring/protocol'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { formatTimestamp, StatusBadge } from '../shared'

export function OwnershipDeliveryCard({
  data,
  isAdmin,
  previewPending,
  retrying,
  onRequestOwnership,
  onRetry,
}: {
  data: MachineConfigurationDTO
  isAdmin: boolean
  previewPending: boolean
  retrying: boolean
  onRequestOwnership: (mode: 'managed' | 'local') => void
  onRetry: (renewGeneration: boolean) => void
}) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="text-base">Ownership and delivery</CardTitle>
            <CardDescription>
              Local configuration on the machine is never overwritten. Centralized configuration is
              stored as a separate overlay and restored to local behavior when returned to local
              mode.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline">
              {data.ownership === 'managed' ? 'Centrally managed' : 'Locally configured'}
            </Badge>
            <StatusBadge status={data.deliveryStatus} />
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {data.ownership === 'local' &&
          data.deliveryStatus === 'out-of-sync' &&
          data.lastFailureCode === 'agent_ahead_of_server' && (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
              The agent reports an active centrally managed configuration (revision{' '}
              {data.appliedRevision ?? '?'}) while this server records local ownership. This can
              happen after restoring an older server database. The agent configuration is preserved
              until you choose an action: centralize with a renewed generation to adopt managed
              control, or reset to the machine&apos;s local configuration.
            </div>
          )}
        {!data.supportsManagement && (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
            This agent does not advertise <code>monitoring_config.v1</code>. It is not marked
            synchronized and will not receive centralized configuration. Upgrade the agent to manage
            it centrally.
          </div>
        )}
        <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-xs text-muted-foreground">Profile</dt>
            <dd className="font-medium">{data.profileName ?? 'None (global defaults)'}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Desired revision</dt>
            <dd className="font-medium">
              {data.desiredRevision > 0 ? data.desiredRevision : '—'}
              {data.desiredRevision > 0 && (
                <span className="ml-2 font-mono text-[10px] text-muted-foreground">
                  {data.generation.slice(0, 8)} · {data.desiredDigest?.slice(0, 8)}
                </span>
              )}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Applied revision</dt>
            <dd className="font-medium">
              {data.appliedRevision ?? '—'}
              {data.appliedAt ? (
                <span className="ml-2 text-xs text-muted-foreground">
                  {formatTimestamp(data.appliedAt)}
                </span>
              ) : null}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Last acknowledged</dt>
            <dd className="font-medium">
              {data.lastAckAt ? formatTimestamp(data.lastAckAt) : 'Never'}
            </dd>
          </div>
        </dl>
        {(data.lastFailureCode || data.retryCount > 0) && (
          <div className="rounded border p-2 text-xs">
            {data.lastFailureCode && (
              <div>
                <span className="font-medium">Last failure:</span>{' '}
                <code>{data.lastFailureCode}</code>
                {data.lastFailureRevision ? ` (revision ${data.lastFailureRevision})` : ''}
                {data.lastFailureAt ? ` · ${formatTimestamp(data.lastFailureAt)}` : ''}
              </div>
            )}
            {data.retryCount > 0 && (
              <div className="text-muted-foreground">
                Delivery attempts: {data.retryCount}
                {data.nextRetryAt ? ` · next retry ${formatTimestamp(data.nextRetryAt)}` : ''}
              </div>
            )}
            {data.lastAttemptAt && (
              <div className="text-muted-foreground">
                Last attempt: {formatTimestamp(data.lastAttemptAt)}
              </div>
            )}
          </div>
        )}
        {isAdmin && (
          <div className="flex flex-wrap gap-2">
            {data.ownership === 'local' ? (
              <>
                <Button
                  size="sm"
                  disabled={!data.supportsManagement || previewPending}
                  onClick={() => onRequestOwnership('managed')}
                >
                  Centralize machine…
                </Button>
                {data.deliveryStatus === 'out-of-sync' &&
                  data.lastFailureCode === 'agent_ahead_of_server' && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={retrying}
                      onClick={() => onRetry(true)}
                    >
                      Reset agent to local configuration…
                    </Button>
                  )}
              </>
            ) : (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={previewPending}
                  onClick={() => onRequestOwnership('local')}
                >
                  Return to local configuration…
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={retrying}
                  onClick={() => onRetry(data.lastFailureCode === 'agent_ahead_of_server')}
                >
                  {data.lastFailureCode === 'agent_ahead_of_server'
                    ? 'Renew generation & resend'
                    : 'Retry delivery'}
                </Button>
              </>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
