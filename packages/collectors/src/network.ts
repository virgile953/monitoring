import os from 'node:os'
import type { NetworkInterfaceSample } from '@monitoring/protocol'
import { classifyInterface } from '@monitoring/shared'
import { readNumber, readText, readTrimmed } from './linux.ts'

interface PreviousCounters {
  rxBytes: number
  txBytes: number
  at: number
}

const previous = new Map<string, PreviousCounters>()

export async function collectNetwork(): Promise<NetworkInterfaceSample[]> {
  const raw = (await readText('/proc/net/dev')) ?? ''
  const addresses = os.networkInterfaces()
  const now = Date.now()
  const samples: NetworkInterfaceSample[] = []
  for (const line of raw.split('\n')) {
    const colon = line.indexOf(':')
    if (colon < 0) continue
    const name = line.slice(0, colon).trim()
    if (!name) continue
    const parts = line
      .slice(colon + 1)
      .trim()
      .split(/\s+/)
      .map(Number)
    if (parts.length < 16 || parts.some((value) => Number.isNaN(value))) continue
    const rxBytes = parts[0] ?? 0
    const rxPackets = parts[1] ?? 0
    const rxErrors = parts[2] ?? 0
    const rxDropped = parts[3] ?? 0
    const txBytes = parts[8] ?? 0
    const txPackets = parts[9] ?? 0
    const txErrors = parts[10] ?? 0
    const txDropped = parts[11] ?? 0
    const prior = previous.get(name)
    const elapsed = prior ? (now - prior.at) / 1000 : 0
    let rxBps: number | null = null
    let txBps: number | null = null
    if (prior && elapsed > 0) {
      const rxDelta = rxBytes - prior.rxBytes
      const txDelta = txBytes - prior.txBytes
      rxBps = rxDelta >= 0 ? rxDelta / elapsed : null
      txBps = txDelta >= 0 ? txDelta / elapsed : null
    }
    previous.set(name, { rxBytes, txBytes, at: now })
    const speedMbps = await readNumber(`/sys/class/net/${name}/speed`)
    const operstate = await readTrimmed(`/sys/class/net/${name}/operstate`)
    const classification = classifyInterface(name)
    const iface = addresses[name] ?? []
    samples.push({
      interface: name,
      rxBytes,
      txBytes,
      rxPackets,
      txPackets,
      rxErrors,
      txErrors,
      rxDropped,
      txDropped,
      rxBps,
      txBps,
      linkUp: operstate ? operstate === 'up' : null,
      speedMbps: speedMbps !== null && speedMbps > 0 ? speedMbps : null,
      addresses: iface.map((entry) => entry.address),
      classification,
    })
  }
  return samples
}

export function resetNetworkRates(): void {
  previous.clear()
}
