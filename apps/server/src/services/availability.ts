import type { AppDatabase } from '@monitoring/database'
import { machines } from '@monitoring/database'
import { eq } from 'drizzle-orm'
import type { Logger } from '../logger.ts'
import {
  effectiveAvailabilityWindows,
  effectiveHeartbeatMsForMachine,
} from './agent-configuration/common.ts'
import type { MachineService } from './machines.ts'

/**
 * Receipt-time availability tracking. WebSocket connectivity is deliberately not
 * treated as evidence of availability: only authenticated heartbeats/telemetry are.
 */
export class AvailabilityService {
  private timer: ReturnType<typeof setInterval> | null = null
  private startedAt = 0

  constructor(
    private readonly db: AppDatabase,
    private readonly machineService: MachineService,
    private readonly logger: Logger,
  ) {}

  start(): void {
    if (this.timer) return
    this.startedAt = Date.now()
    this.timer = setInterval(() => this.tick(), 5_000)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  tick(now = Date.now()): void {
    if (now - this.startedAt < 15_000) return
    const rows = this.db.select().from(machines).all()
    for (const row of rows) {
      if (row.status === 'disabled' || row.status === 'pending') continue

      if (row.status === 'maintenance') {
        if (row.maintenanceUntil && row.maintenanceUntil <= now) {
          const recent = row.lastHeartbeatAt !== null && now - row.lastHeartbeatAt < 60_000
          this.machineService.transition(row.id, recent ? 'online' : 'offline', 'maintenance-ended')
          if (row.availabilityPolicy === 'maintenance') {
            this.db
              .update(machines)
              .set({ availabilityPolicy: 'on-demand', updatedAt: now })
              .where(eq(machines.id, row.id))
              .run()
          }
        }
        continue
      }

      const lastPresence = row.lastHeartbeatAt ?? row.lastSeenAt
      if (!lastPresence) continue
      const age = now - lastPresence
      const windows = effectiveAvailabilityWindows(
        row.unreachableAfterSeconds || 20,
        row.offlineAfterSeconds || 60,
        effectiveHeartbeatMsForMachine(this.db, row.id),
      )
      const unreachableMs = windows.unreachableMs
      const offlineMs = windows.offlineMs

      if (age >= offlineMs && row.status !== 'offline') {
        this.machineService.transition(row.id, 'offline', 'heartbeat-timeout')
      } else if (
        age >= unreachableMs &&
        age < offlineMs &&
        (row.status === 'online' || row.status === 'degraded')
      ) {
        this.machineService.transition(row.id, 'unreachable', 'heartbeat-delayed')
      }
    }
  }

  /** Called when an agent disconnects. Status is left to the receipt-time timer. */
  noteDisconnect(machineId: string, at: number): void {
    const row = this.machineService.getRow(machineId)
    if (!row) return
    this.logger.info('agent.websocket.disconnected', { machineId, at, status: row.status })
  }
}
