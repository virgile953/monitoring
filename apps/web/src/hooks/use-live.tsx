import type { ServerToDashboardMessage, SpeedtestDTO } from '@monitoring/protocol'
import { useQueryClient } from '@tanstack/react-query'
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { queryKeys } from '@/lib/api'
import { pushLivePoint } from '@/lib/live-buffer'
import { type LivePoint, livePointFromTelemetry } from '@/lib/live-point'

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected'

const EMPTY: LivePoint[] = []
const buffers = new Map<string, LivePoint[]>()
const listeners = new Map<string, Set<() => void>>()
const speedtestByMachine = new Map<string, SpeedtestDTO>()
const speedtestListeners = new Map<string, Set<() => void>>()
const statusListeners = new Set<() => void>()
let status: ConnectionStatus = 'disconnected'

function setStatus(next: ConnectionStatus): void {
  if (status === next) return
  status = next
  for (const listener of statusListeners) listener()
}

function pushPoint(machineId: string, point: LivePoint): void {
  const current = buffers.get(machineId) ?? []
  const next = pushLivePoint(current, point)
  if (next === current) return
  buffers.set(machineId, next)
  for (const listener of listeners.get(machineId) ?? []) listener()
}

function subscribeMachine(machineId: string, listener: () => void): () => void {
  const set = listeners.get(machineId) ?? new Set()
  set.add(listener)
  listeners.set(machineId, set)
  return () => {
    set.delete(listener)
    if (set.size === 0) listeners.delete(machineId)
  }
}

function publishSpeedtest(test: SpeedtestDTO): void {
  speedtestByMachine.set(test.machineId, test)
  for (const listener of speedtestListeners.get(test.machineId) ?? []) listener()
}

function subscribeSpeedtest(machineId: string, listener: () => void): () => void {
  const set = speedtestListeners.get(machineId) ?? new Set()
  set.add(listener)
  speedtestListeners.set(machineId, set)
  return () => {
    set.delete(listener)
    if (set.size === 0) speedtestListeners.delete(machineId)
  }
}

export function useLiveTelemetry(machineId: string | undefined, limit = 120): LivePoint[] {
  const buffer = useSyncExternalStore(
    (listener) => (machineId ? subscribeMachine(machineId, listener) : () => undefined),
    () => {
      if (!machineId) return EMPTY
      return buffers.get(machineId) ?? EMPTY
    },
    () => EMPTY,
  )
  return useMemo(() => (buffer.length > limit ? buffer.slice(-limit) : buffer), [buffer, limit])
}

export function useLiveSpeedtest(machineId: string | undefined): SpeedtestDTO | null {
  return useSyncExternalStore(
    (listener) => (machineId ? subscribeSpeedtest(machineId, listener) : () => undefined),
    () => (machineId ? (speedtestByMachine.get(machineId) ?? null) : null),
    () => null,
  )
}

export function useConnectionStatus(): ConnectionStatus {
  return useSyncExternalStore(
    (listener) => {
      statusListeners.add(listener)
      return () => statusListeners.delete(listener)
    },
    () => status,
    () => 'disconnected' as const,
  )
}

/** Clears all user-scoped live buffers and state when identity changes or logout occurs. */
export function resetLiveState(): void {
  buffers.clear()
  for (const set of listeners.values()) for (const listener of set) listener()
  speedtestByMachine.clear()
  for (const set of speedtestListeners.values()) for (const listener of set) listener()
  setStatus('disconnected')
}

const LiveContext = createContext<{ status: ConnectionStatus }>({ status: 'disconnected' })

export function LiveProvider({ children }: { children: ReactNode }): ReactNode {
  const queryClient = useQueryClient()
  const [connection, setConnection] = useState<ConnectionStatus>('connecting')
  const attempt = useRef(0)
  const socketRef = useRef<WebSocket | null>(null)

  useEffect(() => {
    let disposed = false
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined
    let pingTimer: ReturnType<typeof setInterval> | undefined

    const connect = () => {
      if (disposed) return
      setStatus('connecting')
      setConnection('connecting')
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
      const socket = new WebSocket(`${protocol}//${window.location.host}/ws/dashboard`)
      socketRef.current = socket
      socket.onopen = () => {
        if (disposed) return
        attempt.current = 0
        setStatus('connected')
        setConnection('connected')
        pingTimer = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'ping' }))
        }, 25_000)
      }
      socket.onmessage = (event) => {
        let message: ServerToDashboardMessage
        try {
          message = JSON.parse(String(event.data)) as ServerToDashboardMessage
        } catch {
          return
        }
        switch (message.type) {
          case 'telemetry': {
            pushPoint(message.machineId, livePointFromTelemetry(message))
            break
          }
          case 'snapshot': {
            void queryClient.invalidateQueries({ queryKey: queryKeys.machines })
            void queryClient.invalidateQueries({ queryKey: queryKeys.overview })
            void queryClient.invalidateQueries({ queryKey: queryKeys.incidents() })
            break
          }
          case 'machine.updated':
            void queryClient.invalidateQueries({ queryKey: queryKeys.machines })
            void queryClient.invalidateQueries({ queryKey: queryKeys.overview })
            void queryClient.invalidateQueries({ queryKey: queryKeys.machine(message.machine.id) })
            break
          case 'incident.updated':
            void queryClient.invalidateQueries({ queryKey: queryKeys.incidents() })
            void queryClient.invalidateQueries({ queryKey: queryKeys.overview })
            if (message.incident.machineId) {
              void queryClient.invalidateQueries({
                queryKey: queryKeys.machine(message.incident.machineId),
              })
            }
            break
          case 'event':
            void queryClient.invalidateQueries({ queryKey: queryKeys.events })
            void queryClient.invalidateQueries({ queryKey: queryKeys.overview })
            break
          case 'provisioning.updated':
            void queryClient.invalidateQueries({ queryKey: queryKeys.provisioningJobs })
            void queryClient.invalidateQueries({ queryKey: queryKeys.machines })
            break
          case 'speedtest.updated': {
            publishSpeedtest(message.test)
            if (!message.test.live) {
              void queryClient.invalidateQueries({
                queryKey: queryKeys.speedtests(message.test.machineId),
              })
            }
            break
          }
          case 'agent-configuration.updated':
            void queryClient.invalidateQueries({ queryKey: queryKeys.agentConfiguration.all })
            if (message.machineId) {
              void queryClient.invalidateQueries({
                queryKey: queryKeys.agentConfiguration.machine(message.machineId),
              })
              void queryClient.invalidateQueries({
                queryKey: queryKeys.agentConfiguration.revisions(message.machineId),
              })
            }
            break
          case 'error':
            break
          default:
            break
        }
      }
      socket.onclose = () => {
        if (disposed) return
        setStatus('disconnected')
        setConnection('disconnected')
        if (pingTimer) clearInterval(pingTimer)
        const delay = Math.min(15_000, 750 * 2 ** attempt.current) * (0.7 + Math.random() * 0.6)
        attempt.current += 1
        reconnectTimer = setTimeout(connect, delay)
      }
      socket.onerror = () => socket.close()
    }

    connect()
    const onOnline = () => {
      if (socketRef.current?.readyState !== WebSocket.OPEN) {
        if (reconnectTimer) clearTimeout(reconnectTimer)
        connect()
      }
    }
    window.addEventListener('online', onOnline)

    return () => {
      disposed = true
      window.removeEventListener('online', onOnline)
      if (reconnectTimer) clearTimeout(reconnectTimer)
      if (pingTimer) clearInterval(pingTimer)
      socketRef.current?.close()
    }
  }, [queryClient])

  const value = useMemo(() => ({ status: connection }), [connection])
  return <LiveContext.Provider value={value}>{children}</LiveContext.Provider>
}

export function useLive(): { status: ConnectionStatus } {
  return useContext(LiveContext)
}
