import type { DiskSample } from '@monitoring/protocol'
import { readText, readTrimmed } from './linux.ts'

interface PreviousDisk {
  readBytes: number
  writeBytes: number
  readOps: number
  writeOps: number
  ioTimeMs: number
  at: number
}

const previous = new Map<string, PreviousDisk>()
const EXCLUDED = /^(loop|ram|zram|fd|sr|dm-|md|nbd)/

export async function collectDisks(): Promise<DiskSample[]> {
  const raw = (await readText('/proc/diskstats')) ?? ''
  const now = Date.now()
  const samples: DiskSample[] = []
  for (const line of raw.split('\n')) {
    const parts = line.trim().split(/\s+/)
    if (parts.length < 14) continue
    const device = parts[2] ?? ''
    if (!device || EXCLUDED.test(device)) continue
    const partition = await readTrimmed(`/sys/block/${device}/partition`)
    if (partition !== null) continue
    const isVirtual = ['vda', 'vdb', 'vdc', 'xvda', 'xvdb', 'sda'].includes(device)
    if (
      !isVirtual &&
      !/^nvme\d+n\d+$/.test(device) &&
      !/^sd[a-z]+$/.test(device) &&
      !/^vd[a-z]+$/.test(device)
    ) {
      continue
    }
    const sectorsRead = Number(parts[3] ?? 0)
    const sectorsWritten = Number(parts[7] ?? 0)
    const readOps = Number(parts[4] ?? 0)
    const writeOps = Number(parts[8] ?? 0)
    const ioTimeMs = Number(parts[10] ?? 0)
    const readBytes = sectorsRead * 512
    const writeBytes = sectorsWritten * 512
    const prior = previous.get(device)
    const elapsed = prior ? (now - prior.at) / 1000 : 0
    let readBps: number | null = null
    let writeBps: number | null = null
    let utilizationPct: number | null = null
    let latencyMs: number | null = null
    if (prior && elapsed > 0) {
      const readDelta = readBytes - prior.readBytes
      const writeDelta = writeBytes - prior.writeBytes
      const ioDelta = ioTimeMs - prior.ioTimeMs
      readBps = readDelta >= 0 ? readDelta / elapsed : null
      writeBps = writeDelta >= 0 ? writeDelta / elapsed : null
      utilizationPct = ioDelta >= 0 ? Math.min(100, (ioDelta / (elapsed * 1000)) * 100) : null
      const opsDelta = readOps + writeOps - prior.readOps - prior.writeOps
      latencyMs = opsDelta > 0 && ioDelta >= 0 ? ioDelta / opsDelta : null
    }
    previous.set(device, { readBytes, writeBytes, readOps, writeOps, ioTimeMs, at: now })
    const model = await readTrimmed(`/sys/block/${device}/device/model`)
    samples.push({
      device,
      readBytes,
      writeBytes,
      readOps,
      writeOps,
      readBps,
      writeBps,
      utilizationPct,
      latencyMs,
      model: model ?? null,
    })
  }
  return samples
}
