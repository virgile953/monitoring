import type { AppDatabase } from '@monitoring/database'
import { machines, networkInterfaces } from '@monitoring/database'
import { and, eq } from 'drizzle-orm'
import type { EventBus } from '../events.ts'

export type AnnouncedInterface = {
  name: string
  classification: string
  addresses: string[]
  speedMbps: number | null
  linkUp: boolean | null
}

/** Records interfaces announced by a connecting agent and refreshes machine addresses. */
export function recordAnnouncedInterfaces(
  db: AppDatabase,
  bus: EventBus,
  machineId: string,
  interfaces: AnnouncedInterface[],
  tailscale: { dnsName?: string | null } | null,
  at: number,
): void {
  const machineAddresses = new Set<string>()
  const publicClasses = new Set(['ethernet', 'public-vps', 'wireless', 'tailscale'])
  for (const iface of interfaces) {
    if (publicClasses.has(iface.classification)) {
      for (const address of iface.addresses) {
        const value = address.split('/')[0]?.replace(/%.*$/, '') ?? ''
        if (!value || value === '127.0.0.1' || value === '::1' || value.startsWith('fe80:'))
          continue
        machineAddresses.add(value)
      }
    }
    const existing = db
      .select()
      .from(networkInterfaces)
      .where(
        and(eq(networkInterfaces.machineId, machineId), eq(networkInterfaces.name, iface.name)),
      )
      .get()
    if (existing) {
      db.update(networkInterfaces)
        .set({
          classification: iface.classification,
          addresses: iface.addresses,
          speedMbps: iface.speedMbps,
          linkUp: iface.linkUp,
          lastSeenAt: at,
        })
        .where(
          and(eq(networkInterfaces.machineId, machineId), eq(networkInterfaces.name, iface.name)),
        )
        .run()
    } else {
      db.insert(networkInterfaces)
        .values({
          machineId,
          name: iface.name,
          classification: iface.classification,
          addresses: iface.addresses,
          speedMbps: iface.speedMbps,
          linkUp: iface.linkUp,
          monitored: true,
          accounting: false,
          lastSeenAt: at,
        })
        .run()
    }
  }
  const updates: { ipAddresses?: string[]; tailscaleDnsName?: string; updatedAt: number } = {
    updatedAt: at,
  }
  if (machineAddresses.size > 0) updates.ipAddresses = [...machineAddresses].slice(0, 32)
  if (tailscale?.dnsName) updates.tailscaleDnsName = tailscale.dnsName
  if (updates.ipAddresses || updates.tailscaleDnsName) {
    db.update(machines).set(updates).where(eq(machines.id, machineId)).run()
    bus.emit('machine.changed', { machineId })
  }
}
