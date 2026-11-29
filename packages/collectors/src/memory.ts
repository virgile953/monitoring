import type { MemorySample } from '@monitoring/protocol'
import { readText } from './linux.ts'

export async function collectMemory(): Promise<MemorySample> {
  const raw = (await readText('/proc/meminfo')) ?? ''
  const values = new Map<string, number>()
  for (const line of raw.split('\n')) {
    const match = /^([A-Za-z_()0-9]+):\s+(\d+)(?:\s+kB)?/.exec(line)
    if (!match?.[1] || !match[2]) continue
    values.set(match[1], Number(match[2]) * 1024)
  }
  const total = values.get('MemTotal') ?? 0
  const free = values.get('MemFree') ?? 0
  const available = values.get('MemAvailable') ?? free
  const cached = values.get('Cached') ?? 0
  const buffers = values.get('Buffers') ?? 0
  const swapTotal = values.get('SwapTotal') ?? 0
  const swapFree = values.get('SwapFree') ?? 0
  const used = Math.max(0, total - available)
  return {
    totalBytes: total,
    usedBytes: used,
    availableBytes: available,
    cachedBytes: cached,
    buffersBytes: buffers,
    swapTotalBytes: swapTotal,
    swapUsedBytes: Math.max(0, swapTotal - swapFree),
  }
}
