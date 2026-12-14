import type { AppDatabase } from '@monitoring/database'
import {
  availabilityEvents,
  containers,
  machines,
  networkInterfaces,
  services as servicesTable,
} from '@monitoring/database'
import { and, asc, desc, eq } from 'drizzle-orm'
import { changesOf } from '../db-utils.ts'
import type { EventBus } from '../events.ts'
import type { MachineService } from './machines.ts'

export function monitoredInterfaces(db: AppDatabase) {
  return db.select().from(networkInterfaces).where(eq(networkInterfaces.monitored, true)).all()
}

export function serviceInventory(db: AppDatabase, engines: MachineService) {
  return db
    .select({ service: servicesTable, machineName: machines.displayName })
    .from(servicesTable)
    .innerJoin(machines, eq(machines.id, servicesTable.machineId))
    .orderBy(asc(machines.displayName), asc(servicesTable.name))
    .all()
    .map((row) => ({ ...engines.serviceDto(row.service), machineName: row.machineName }))
}

export function containerInventory(db: AppDatabase, engines: MachineService) {
  return db
    .select({ container: containers, machineName: machines.displayName })
    .from(containers)
    .innerJoin(machines, eq(machines.id, containers.machineId))
    .orderBy(asc(machines.displayName), asc(containers.name))
    .all()
    .map((row) => ({ ...engines.containerDto(row.container), machineName: row.machineName }))
}

export function eventFeed(
  db: AppDatabase,
  engines: MachineService,
  options: { limit: number; machineId?: string },
) {
  const base = db
    .select({ event: availabilityEvents, machineName: machines.displayName })
    .from(availabilityEvents)
    .innerJoin(machines, eq(machines.id, availabilityEvents.machineId))
  const rows = (
    options.machineId ? base.where(eq(availabilityEvents.machineId, options.machineId)) : base
  )
    .orderBy(desc(availabilityEvents.at))
    .limit(options.limit)
    .all()
  return rows.map((row) => ({ ...engines.eventDto(row.event), machineName: row.machineName }))
}

export function updateService(
  db: AppDatabase,
  bus: EventBus,
  machineId: string,
  name: string,
  patch: { monitored?: boolean; ignored?: boolean },
): boolean {
  const updated = db
    .update(servicesTable)
    .set({ ...patch, updatedAt: Date.now() })
    .where(and(eq(servicesTable.machineId, machineId), eq(servicesTable.name, name)))
    .run()
  if (changesOf(updated) === 0) return false
  bus.emit('service.changed', { machineId })
  return true
}
