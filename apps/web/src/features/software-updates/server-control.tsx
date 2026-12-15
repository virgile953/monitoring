import type { ServerUpdateSummaryDTO } from '@monitoring/protocol'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { RackyBrand } from '@/components/branding/racky-brand'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { api, queryKeys } from '@/lib/api'

interface Plan {
  from: string
  target: string
  digest: string
  migration: string
}
interface Entry {
  id: string
  stage: string
  target: string
  previous: string
  at: number
  updated: number
  actor: string
}
interface Status {
  mode: string
  plan?: Plan
  history: Entry[]
  blocker?: string
}
const url = '/software-updates/server'
export const pendingKey = 'rackonte-server-request'
const terminal = ['completed', 'failed', 'recovered', 'cancelled', 'intervention']
export function ServerControl({ server }: { server: ServerUpdateSummaryDTO }) {
  const [review, setReview] = useState<Plan>()
  const [time, setTime] = useState('')
  const status = useQuery({
    queryKey: queryKeys.softwareUpdates.server,
    queryFn: () => api.get<Status>(url),
    refetchInterval: (q) =>
      q.state.error
        ? Math.min(30000, 2000 * 2 ** Math.min(q.state.errorUpdateCount, 4))
        : q.state.data?.history.some((e) => !terminal.includes(e.stage))
          ? 3000
          : 30000,
  })
  const data = status.data
  const latest = data?.history[0]
  const active = latest && !terminal.includes(latest.stage)
  const submit = useMutation({
    mutationFn: async (cancel: boolean) => {
      const id = cancel ? latest!.id : crypto.randomUUID()
      const at = cancel ? latest!.at : time ? new Date(time).getTime() : Date.now()
      if (!cancel) sessionStorage.setItem(pendingKey, id)
      return api.post(url, {
        id,
        action: cancel ? 'cancel' : 'install',
        confirmed: true,
        target: cancel ? latest!.target : review!.target,
        digest: cancel ? '0'.repeat(64) : review!.digest,
        at,
      })
    },
    onSuccess: () => {
      setTime('')
      setReview(undefined)
      void status.refetch()
    },
  })
  useEffect(() => {
    if (
      latest &&
      terminal.includes(latest.stage) &&
      sessionStorage.getItem(pendingKey) === latest.id
    ) {
      sessionStorage.removeItem(pendingKey)
      if (latest.stage === 'completed') location.reload()
    }
  }, [latest])
  const plan = data?.plan
  const verified =
    plan &&
    plan.from === server.installedVersion &&
    plan.target === server.availableVersion &&
    server.availableRelease?.artifacts.some((a) => a.checksum === plan.digest)
  const activeStage = latest && !terminal.includes(latest.stage)
  const coordinatorStatus = status.error
    ? 'degraded'
    : latest?.stage === 'intervention' || latest?.stage === 'failed'
      ? 'degraded'
      : activeStage
        ? 'updating'
        : 'idle'
  const coordinatorReaction =
    latest?.stage === 'completed'
      ? 'success'
      : latest?.stage === 'failed'
        ? 'failure'
        : latest?.stage === 'recovered'
          ? 'recovery'
          : null
  return (
    <Card className="mb-3">
      <CardHeader className="flex-row items-center justify-between gap-2">
        <CardTitle>Native update coordinator · {data?.mode ?? 'Checking'}</CardTitle>
        <RackyBrand
          size={54}
          status={coordinatorStatus}
          reaction={coordinatorReaction}
          reactionKey={latest ? `${latest.id}:${latest.stage}` : undefined}
          label={
            activeStage
              ? 'Racky is coordinating the server update'
              : latest?.stage === 'completed'
                ? 'Racky reports the server update completed'
                : latest?.stage === 'failed' || latest?.stage === 'intervention'
                  ? 'Racky reports an update problem'
                  : 'Racky coordinator assistant'
          }
        />
      </CardHeader>
      <CardContent className="space-y-3 text-xs" aria-live="polite">
        {status.error ? (
          <p>
            Reconnecting to Rackonte. If the interruption continues, inspect the coordinator journal
            before retrying.
          </p>
        ) : null}
        {submit.error ? <p role="alert">{submit.error.message}</p> : null}
        {data?.mode === 'manual' ? <p>Manual installation. No coordinator enabled.</p> : null}
        {data?.mode === 'unreachable' ? (
          <p>Coordinator unreachable. Check the service and socket permissions.</p>
        ) : null}
        {!active && data?.blocker ? <p>{data.blocker}</p> : null}
        {latest?.stage === 'intervention' ? (
          <p>
            Operator intervention required. Preserve the current database and backup. Check
            migrations before restarting any release.
          </p>
        ) : null}
        {active && latest?.stage === 'scheduled' ? (
          <Button size="sm" disabled={submit.isPending} onClick={() => submit.mutate(true)}>
            Cancel scheduled update
          </Button>
        ) : null}
        {plan && !verified ? (
          <p>The approved archive must match the installed version and selected catalog release.</p>
        ) : null}
        {!active && latest?.stage !== 'intervention' && verified && !status.error && plan ? (
          review?.digest === plan.digest ? (
            <div className="space-y-3">
              <strong>
                Review {plan.from} → {plan.target}
              </strong>
              <p>{server.releaseNotes}</p>
              <p>
                Signed Linux archive verified. Migration {plan.migration} must remain unchanged. The
                coordinator stops the application, verifies a new SQLite backup and checks readiness
                after restart. Recovery permits one compatible application rollback.
              </p>
              <label htmlFor="server-start">
                Optional start time · {Intl.DateTimeFormat().resolvedOptions().timeZone} · 15 minute
                window
                <Input
                  id="server-start"
                  type="datetime-local"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                />
              </label>
              <div className="flex gap-2">
                <Button
                  disabled={
                    submit.isPending || Boolean(time && new Date(time).getTime() <= Date.now())
                  }
                  onClick={() => submit.mutate(false)}
                >
                  {time ? 'Confirm schedule' : 'Confirm update now'}
                </Button>
                <Button variant="outline" onClick={() => setReview(undefined)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <Button onClick={() => setReview(plan)}>Review approved update</Button>
          )
        ) : null}
        {data?.history.map((e) => (
          <div key={e.id} className="border-t pt-2 break-all">
            <strong>
              {e.previous} → {e.target} · {e.stage}
            </strong>{' '}
            · {new Date(e.at).toLocaleString()}
            <p className="text-muted-foreground">
              Requested by {e.actor} · Updated {new Date(e.updated).toLocaleString()} · {e.id}
            </p>
          </div>
        ))}
      </CardContent>
    </Card>
  )
}
