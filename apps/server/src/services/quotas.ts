import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '@monitoring/database'
import {
  machines,
  networkUsageDaily,
  providerQuotaGroups,
  providerQuotaMembers,
} from '@monitoring/database'
import type { QuotaGroupDTO } from '@monitoring/protocol'
import { DAY } from '@monitoring/shared'
import { and, eq, gte, inArray, sum } from 'drizzle-orm'

export type QuotaGroupInput = {
  name?: string
  provider?: string
  monthlyOutboundLimitBytes?: number | null
  monthlyInboundLimitBytes?: number | null
  resetDay?: number
  softThresholdPct?: number
  notes?: string | null
  machineIds?: string[]
}

export class QuotaService {
  constructor(private readonly db: AppDatabase) {}

  createGroup(input: {
    name: string
    provider: string
    monthlyOutboundLimitBytes?: number | null
    monthlyInboundLimitBytes?: number | null
    resetDay?: number
    softThresholdPct?: number
    notes?: string | null
    machineIds?: string[]
  }): QuotaGroupDTO | null {
    const id = randomUUID()
    const now = Date.now()
    this.db.transaction((tx) => {
      tx.insert(providerQuotaGroups)
        .values({
          id,
          name: input.name,
          provider: input.provider,
          monthlyOutboundLimitBytes: input.monthlyOutboundLimitBytes ?? null,
          monthlyInboundLimitBytes: input.monthlyInboundLimitBytes ?? null,
          resetDay: input.resetDay ?? 1,
          softThresholdPct: input.softThresholdPct ?? 80,
          notes: input.notes ?? null,
          createdAt: now,
          updatedAt: now,
        })
        .run()
      for (const machineId of input.machineIds ?? []) {
        tx.insert(providerQuotaMembers)
          .values({ groupId: id, machineId })
          .onConflictDoNothing()
          .run()
      }
    })
    return this.list().find((group) => group.id === id) ?? null
  }

  updateGroup(id: string, input: QuotaGroupInput): QuotaGroupDTO | null {
    const values: Record<string, unknown> = { updatedAt: Date.now() }
    for (const field of [
      'name',
      'provider',
      'monthlyOutboundLimitBytes',
      'monthlyInboundLimitBytes',
      'resetDay',
      'softThresholdPct',
      'notes',
    ] as const) {
      if (input[field] !== undefined) values[field] = input[field]
    }
    this.db.transaction((tx) => {
      tx.update(providerQuotaGroups).set(values).where(eq(providerQuotaGroups.id, id)).run()
      if (input.machineIds) {
        tx.delete(providerQuotaMembers).where(eq(providerQuotaMembers.groupId, id)).run()
        for (const machineId of input.machineIds) {
          tx.insert(providerQuotaMembers)
            .values({ groupId: id, machineId })
            .onConflictDoNothing()
            .run()
        }
      }
    })
    return this.list().find((item) => item.id === id) ?? null
  }

  removeGroup(id: string): void {
    this.db.delete(providerQuotaGroups).where(eq(providerQuotaGroups.id, id)).run()
  }

  cycleStart(now: number, resetDay: number): number {
    const date = new Date(now)
    const day = Math.min(Math.max(resetDay, 1), 28)
    const thisMonth = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), day)
    if (thisMonth <= now) return thisMonth
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, day)
  }

  usage(
    groupId: string,
    now = Date.now(),
  ): {
    tx: number
    rx: number
    incomplete: boolean
    perMachine: Map<string, { tx: number; rx: number }>
    start: number
    end: number
  } {
    const group = this.db
      .select()
      .from(providerQuotaGroups)
      .where(eq(providerQuotaGroups.id, groupId))
      .get()
    if (!group)
      return { tx: 0, rx: 0, incomplete: false, perMachine: new Map(), start: now, end: now }
    const start = this.cycleStart(now, group.resetDay)
    const end = Date.UTC(
      new Date(start).getUTCFullYear(),
      new Date(start).getUTCMonth() + 1,
      group.resetDay,
    )
    const members = this.db
      .select({ machineId: providerQuotaMembers.machineId })
      .from(providerQuotaMembers)
      .where(eq(providerQuotaMembers.groupId, groupId))
      .all()
    if (!members.length)
      return { tx: 0, rx: 0, incomplete: false, perMachine: new Map(), start, end }
    const rows = this.db
      .select({
        machineId: networkUsageDaily.machineId,
        tx: sum(networkUsageDaily.txBytes),
        rx: sum(networkUsageDaily.rxBytes),
        incomplete: networkUsageDaily.incomplete,
      })
      .from(networkUsageDaily)
      .where(
        and(
          inArray(
            networkUsageDaily.machineId,
            members.map((member) => member.machineId),
          ),
          gte(networkUsageDaily.dayStart, start),
        ),
      )
      .groupBy(networkUsageDaily.machineId)
      .all()
    const perMachine = new Map<string, { tx: number; rx: number }>()
    let tx = 0
    let rx = 0
    let incomplete = false
    for (const row of rows) {
      const value = { tx: Number(row.tx ?? 0), rx: Number(row.rx ?? 0) }
      perMachine.set(row.machineId, value)
      tx += value.tx
      rx += value.rx
      if (row.incomplete) incomplete = true
    }
    return { tx, rx, incomplete, perMachine, start, end }
  }

  list(now = Date.now()): QuotaGroupDTO[] {
    const groups = this.db
      .select()
      .from(providerQuotaGroups)
      .orderBy(providerQuotaGroups.name)
      .all()
    const members = this.db.select().from(providerQuotaMembers).all()
    return groups.map((group) => {
      const usage = this.usage(group.id, now)
      const memberIds = members
        .filter((member) => member.groupId === group.id)
        .map((member) => member.machineId)
      const names = this.machineNames(memberIds)
      const elapsed = Math.max(1, now - usage.start)
      const total = Math.max(usage.end - usage.start, 1)
      const projectedTx = Math.round((usage.tx / elapsed) * total)
      const limit = group.monthlyOutboundLimitBytes
      return {
        id: group.id,
        name: group.name,
        provider: group.provider,
        monthlyOutboundLimitBytes: group.monthlyOutboundLimitBytes,
        monthlyInboundLimitBytes: group.monthlyInboundLimitBytes,
        resetDay: group.resetDay,
        softThresholdPct: group.softThresholdPct,
        notes: group.notes,
        machineIds: memberIds,
        machines: memberIds.map((id) => ({
          id,
          displayName: names.get(id) ?? id,
          txBytes: usage.perMachine.get(id)?.tx ?? 0,
          rxBytes: usage.perMachine.get(id)?.rx ?? 0,
        })),
        monthTxBytes: usage.tx,
        monthRxBytes: usage.rx,
        projectedTxBytes: projectedTx,
        utilizationPct: limit && limit > 0 ? (usage.tx / limit) * 100 : null,
        incomplete: usage.incomplete,
      }
    })
  }

  private machineNames(ids: string[]): Map<string, string> {
    if (!ids.length) return new Map()
    const rows = this.db
      .select({ id: machines.id, displayName: machines.displayName })
      .from(machines)
      .where(inArray(machines.id, ids))
      .all()
    return new Map(rows.map((row) => [row.id, row.displayName]))
  }
}

export function currentMonthStart(now = Date.now()): number {
  const date = new Date(now)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)
}

export function daysBetween(start: number, end: number): number {
  return Math.max(1, Math.ceil((end - start) / DAY))
}
