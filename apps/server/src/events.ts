import type {
  LatencyCellDTO,
  ProcessSample,
  SpeedtestDTO,
  TelemetrySnapshot,
} from '@monitoring/protocol'
import type { Logger } from './logger.ts'

export interface EventMap {
  'machine.changed': { machineId: string }
  'machine.removed': { machineId: string }
  'auth.session.changed': { userId: string; sessionId?: string }
  'agent.credential.revoked': { machineId: string; credentialId?: string }
  'telemetry.received': {
    machineId: string
    receivedAt: number
    observedAt: number
    netRxBps: number
    netTxBps: number
    snapshot: TelemetrySnapshot
  }
  'incident.changed': { incidentId: string; created: boolean }
  'availability.event': { eventId: number }
  'provisioning.changed': { jobId: string }
  'service.changed': { machineId: string }
  'monitor.changed': { monitorId: string }
  'agent.release.changed': { releaseId: string }
  'latency.changed': { cell: LatencyCellDTO }
  'latency.plan.changed': { sourceMachineId: string }
  'speedtest.updated': { test: SpeedtestDTO }
  'agent.configuration.changed': {
    machineId: string
    change: string
    status: string
    revision: number
  }
  'agent.configuration.summary.changed': {
    kind?: 'defaults' | 'profile' | 'machine'
    profileId?: string | null
    machineId?: string | null
  }
  'processes.received': {
    machineId: string
    observedAt: number
    receivedAt: number
    totalProcessCount: number
    processes: ProcessSample[]
  }
}

type Handler<T> = (payload: T) => void | Promise<void>

export class EventBus {
  private readonly handlers = new Map<keyof EventMap, Set<Handler<never>>>()

  constructor(private readonly logger: Logger) {}

  on<K extends keyof EventMap>(type: K, handler: Handler<EventMap[K]>): () => void {
    const set = this.handlers.get(type) ?? new Set()
    set.add(handler as Handler<never>)
    this.handlers.set(type, set)
    return () => set.delete(handler as Handler<never>)
  }

  emit<K extends keyof EventMap>(type: K, payload: EventMap[K]): void {
    const set = this.handlers.get(type)
    if (!set) return
    for (const handler of set) {
      try {
        const result = (handler as Handler<EventMap[K]>)(payload)
        if (result instanceof Promise) {
          result.catch((error) => {
            this.logger.error('event_handler.failed', {
              type,
              error: error instanceof Error ? error.message : String(error),
            })
          })
        }
      } catch (error) {
        this.logger.error('event_handler.failed', {
          type,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }
}
