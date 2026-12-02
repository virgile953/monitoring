import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '@monitoring/database'
import { alertRules, incidentEvents, incidents, machines } from '@monitoring/database'
import type { IncidentDTO, IncidentEventDTO } from '@monitoring/protocol'
import { type AlertSeverity, SEVERITY_RANK } from '@monitoring/shared'
import { and, desc, eq, inArray } from 'drizzle-orm'
import type { EventBus } from '../events.ts'
import type { Logger } from '../logger.ts'
import type { NotificationService } from './notifications.ts'

export interface RaiseIncidentInput {
  ruleId: string | null
  machineId: string | null
  monitorId?: string | null
  kind: string
  severity: AlertSeverity
  title: string
  message: string
  conditionKey: string
  context?: Record<string, unknown> | null
  cooldownSeconds?: number
  destinationIds?: string[]
}

export class IncidentService {
  constructor(
    private readonly db: AppDatabase,
    private readonly notifications: NotificationService,
    private readonly bus: EventBus,
    private readonly logger: Logger,
  ) {}

  list(
    options: { status?: string; severity?: string; machineId?: string; limit?: number } = {},
  ): IncidentDTO[] {
    const conditions = []
    if (options.status) conditions.push(eq(incidents.status, options.status))
    if (options.severity) conditions.push(eq(incidents.severity, options.severity))
    if (options.machineId) conditions.push(eq(incidents.machineId, options.machineId))
    const rows = this.db
      .select()
      .from(incidents)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(incidents.startedAt))
      .limit(Math.min(options.limit ?? 100, 500))
      .all()
    return this.mapMany(rows)
  }

  active(): IncidentDTO[] {
    const rows = this.db
      .select()
      .from(incidents)
      .where(inArray(incidents.status, ['open', 'acknowledged']))
      .orderBy(desc(incidents.severity), desc(incidents.startedAt))
      .all()
    return this.mapMany(rows)
  }

  get(id: string): IncidentDTO | null {
    const row = this.db.select().from(incidents).where(eq(incidents.id, id)).get()
    return row ? this.mapOne(row, true) : null
  }

  activeByCondition(conditionKey: string) {
    return (
      this.db
        .select()
        .from(incidents)
        .where(
          and(
            eq(incidents.conditionKey, conditionKey),
            inArray(incidents.status, ['open', 'acknowledged']),
          ),
        )
        .get() ?? null
    )
  }

  hasActiveForMachine(machineId: string, kind: string): boolean {
    return Boolean(
      this.db
        .select({ id: incidents.id })
        .from(incidents)
        .where(
          and(
            eq(incidents.machineId, machineId),
            eq(incidents.kind, kind),
            inArray(incidents.status, ['open', 'acknowledged']),
          ),
        )
        .get(),
    )
  }

  raise(input: RaiseIncidentInput): string | null {
    const now = Date.now()
    const active = this.activeByCondition(input.conditionKey)
    if (active) {
      const currentSeverity = active.severity as AlertSeverity
      const escalated = SEVERITY_RANK[input.severity] > SEVERITY_RANK[currentSeverity]
      this.db.transaction((tx) => {
        tx.update(incidents)
          .set({
            message: input.message,
            context: input.context ?? null,
            updatedAt: now,
            ...(escalated ? { severity: input.severity } : {}),
          })
          .where(eq(incidents.id, active.id))
          .run()
        if (escalated) {
          tx.insert(incidentEvents)
            .values({
              incidentId: active.id,
              at: now,
              type: 'escalated',
              message: `Severity escalated from ${currentSeverity} to ${input.severity}.`,
              actor: 'alert-engine',
            })
            .run()
        }
      })
      if (escalated) {
        this.notifications.enqueueForIncident(active.id, 'escalated', input.destinationIds ?? [])
        this.logger.warn('incident.escalated', {
          incidentId: active.id,
          from: currentSeverity,
          to: input.severity,
        })
        this.bus.emit('incident.changed', { incidentId: active.id, created: false })
      }
      return active.id
    }
    const lastResolved = this.db
      .select()
      .from(incidents)
      .where(and(eq(incidents.conditionKey, input.conditionKey), eq(incidents.status, 'resolved')))
      .orderBy(desc(incidents.resolvedAt))
      .limit(1)
      .get()
    if (
      lastResolved?.resolvedAt &&
      now - lastResolved.resolvedAt < (input.cooldownSeconds ?? 900) * 1000
    ) {
      return null
    }
    const id = randomUUID()
    this.db.transaction((tx) => {
      tx.insert(incidents)
        .values({
          id,
          ruleId: input.ruleId,
          machineId: input.machineId,
          monitorId: input.monitorId ?? null,
          kind: input.kind,
          severity: input.severity,
          status: 'open',
          title: input.title,
          message: input.message,
          conditionKey: input.conditionKey,
          dedupeKey: `${input.conditionKey}:${now}`,
          startedAt: now,
          context: input.context ?? null,
          createdAt: now,
          updatedAt: now,
        })
        .run()
      tx.insert(incidentEvents)
        .values({
          incidentId: id,
          at: now,
          type: 'detected',
          message: input.message,
          actor: 'alert-engine',
        })
        .run()
    })
    this.notifications.enqueueForIncident(id, 'opened', input.destinationIds ?? [])
    this.logger.warn('incident.opened', {
      incidentId: id,
      kind: input.kind,
      severity: input.severity,
      machineId: input.machineId,
    })
    this.bus.emit('incident.changed', { incidentId: id, created: true })
    return id
  }

  resolve(conditionKey: string, message: string, actor = 'alert-engine'): boolean {
    const active = this.activeByCondition(conditionKey)
    if (!active) return false
    const now = Date.now()
    this.db.transaction((tx) => {
      tx.update(incidents)
        .set({ status: 'resolved', resolvedAt: now, updatedAt: now })
        .where(eq(incidents.id, active.id))
        .run()
      tx.insert(incidentEvents)
        .values({ incidentId: active.id, at: now, type: 'resolved', message, actor })
        .run()
    })
    const rule = active.ruleId
      ? this.db.select().from(alertRules).where(eq(alertRules.id, active.ruleId)).get()
      : null
    this.notifications.enqueueForIncident(
      active.id,
      'resolved',
      (rule?.destinationIds as string[] | undefined) ?? [],
    )
    this.bus.emit('incident.changed', { incidentId: active.id, created: false })
    return true
  }

  acknowledge(id: string, actor: string): IncidentDTO | null {
    const row = this.db.select().from(incidents).where(eq(incidents.id, id)).get()
    if (!row) return null
    if (row.status !== 'open') return this.mapOne(row, true)
    const now = Date.now()
    this.db.transaction((tx) => {
      tx.update(incidents)
        .set({ status: 'acknowledged', acknowledgedAt: now, acknowledgedBy: actor, updatedAt: now })
        .where(eq(incidents.id, id))
        .run()
      tx.insert(incidentEvents)
        .values({
          incidentId: id,
          at: now,
          type: 'acknowledged',
          message: `Acknowledged by ${actor}`,
          actor,
        })
        .run()
    })
    this.notifications.enqueueForIncident(id, 'acknowledged', [])
    this.bus.emit('incident.changed', { incidentId: id, created: false })
    return this.get(id)
  }

  resolveManual(id: string, actor: string): IncidentDTO | null {
    const row = this.db.select().from(incidents).where(eq(incidents.id, id)).get()
    if (!row) return null
    if (row.status === 'resolved') return this.mapOne(row, true)
    const now = Date.now()
    this.db.transaction((tx) => {
      tx.update(incidents)
        .set({ status: 'resolved', resolvedAt: now, updatedAt: now })
        .where(eq(incidents.id, id))
        .run()
      tx.insert(incidentEvents)
        .values({
          incidentId: id,
          at: now,
          type: 'resolved',
          message: `Resolved manually by ${actor}`,
          actor,
        })
        .run()
    })
    this.notifications.enqueueForIncident(id, 'resolved', [])
    this.bus.emit('incident.changed', { incidentId: id, created: false })
    return this.get(id)
  }

  private mapMany(rows: Array<typeof incidents.$inferSelect>): IncidentDTO[] {
    const machineIds = [
      ...new Set(rows.map((row) => row.machineId).filter((id): id is string => Boolean(id))),
    ]
    const names =
      machineIds.length > 0
        ? new Map(
            this.db
              .select({ id: machines.id, displayName: machines.displayName })
              .from(machines)
              .where(inArray(machines.id, machineIds))
              .all()
              .map((row) => [row.id, row.displayName]),
          )
        : new Map<string, string>()
    return rows.map((row) => ({
      id: row.id,
      ruleId: row.ruleId,
      machineId: row.machineId,
      machineName: row.machineId ? (names.get(row.machineId) ?? null) : null,
      kind: row.kind as IncidentDTO['kind'],
      severity: row.severity as IncidentDTO['severity'],
      status: row.status as IncidentDTO['status'],
      title: row.title,
      message: row.message,
      conditionKey: row.conditionKey,
      dedupeKey: row.dedupeKey,
      startedAt: row.startedAt,
      acknowledgedAt: row.acknowledgedAt,
      acknowledgedBy: row.acknowledgedBy,
      resolvedAt: row.resolvedAt,
      lastNotifiedAt: row.lastNotifiedAt,
      context: row.context,
      events: [],
    }))
  }

  private mapOne(row: typeof incidents.$inferSelect, withEvents: boolean): IncidentDTO {
    const dto = this.mapMany([row])[0]!
    if (!withEvents) return dto
    const events = this.db
      .select()
      .from(incidentEvents)
      .where(eq(incidentEvents.incidentId, row.id))
      .orderBy(incidentEvents.at)
      .all()
    dto.events = events.map(
      (event): IncidentEventDTO => ({
        id: event.id,
        incidentId: event.incidentId,
        at: event.at,
        type: event.type,
        message: event.message,
        actor: event.actor,
      }),
    )
    return dto
  }
}
