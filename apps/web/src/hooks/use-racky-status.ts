import type { OverviewDTO } from '@monitoring/protocol'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import type { RackyStatus } from '@/components/branding/racky/racky.types'
import { resolveRackyStatus } from '@/components/branding/racky/racky-status'
import { api, queryKeys } from '@/lib/api'
import { useConnectionStatus } from './use-live'

export const RACKY_RECONNECT_GRACE_MS = 8_000
export const RACKY_OVERVIEW_FRESH_MS = 45_000

export function useRackyStatus(): {
  status: RackyStatus
  overview: OverviewDTO | undefined
  stale: boolean
  disconnected: boolean
} {
  const connection = useConnectionStatus()
  const overview = useQuery({
    queryKey: queryKeys.overview,
    queryFn: () => api.get<OverviewDTO>('/overview'),
    refetchInterval: 15_000,
    staleTime: 10_000,
  })
  const [settledDisconnected, setSettledDisconnected] = useState(false)
  const lossTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (connection === 'connected') {
      if (lossTimer.current) clearTimeout(lossTimer.current)
      lossTimer.current = null
      setSettledDisconnected(false)
      return
    }
    if (connection !== 'disconnected') return
    if (settledDisconnected || lossTimer.current) return
    lossTimer.current = setTimeout(() => {
      lossTimer.current = null
      setSettledDisconnected(true)
    }, RACKY_RECONNECT_GRACE_MS)
  }, [connection, settledDisconnected])

  useEffect(() => {
    return () => {
      if (lossTimer.current) clearTimeout(lossTimer.current)
      lossTimer.current = null
    }
  }, [])

  const data = overview.data
  const stale = Boolean(data && Date.now() - overview.dataUpdatedAt > RACKY_OVERVIEW_FRESH_MS)
  const snapshot = data
    ? {
        total: data.counts.total,
        online: data.counts.online,
        degraded: data.counts.degraded,
        unreachable: data.counts.unreachable,
        maintenance: data.counts.maintenance,
        disabled: data.counts.disabled,
        pending: data.counts.pending,
        expectedOffline: data.counts.expectedOffline,
        unexpectedOffline: data.counts.unexpectedOffline,
        activeIncidents: data.incidents.active,
        criticalIncidents: data.incidents.critical,
        warningIncidents: data.incidents.warning,
      }
    : undefined
  const effectiveConnection = settledDisconnected
    ? 'disconnected'
    : connection === 'connected'
      ? 'connected'
      : 'connecting'
  const status = resolveRackyStatus({
    connection: effectiveConnection,
    loading: overview.isLoading || (connection === 'connecting' && !data),
    hasData: Boolean(data),
    stale,
    error: Boolean(overview.error),
    snapshot,
  })
  return { status, overview: data, stale, disconnected: settledDisconnected }
}
