import { readdir, readFile, readlink } from 'node:fs/promises'
import { basename } from 'node:path'
import type { ProcessSample } from '@monitoring/protocol'
import { type ProcStat, parseProcStatLine, totalCpu } from './linux.ts'

const USER_HZ = 100
const MAX_PER_RANKING = 80
const MAX_PROCESSES = 160
const LAZY_HALF_LIFE_MS = 30_000

interface ProcessCounters {
  ticks: number
  observedAt: number
  lazyPct: number | null
}

export interface ProcessCollection {
  observedAt: number
  totalProcessCount: number
  processes: ProcessSample[]
}

export interface ParsedProcessStat {
  pid: number
  name: string
  state: string
  ticks: number
  threads: number
  startTicks: number
  rssPages: number
}

/**
 * Parse /proc/<pid>/stat without guessing where the command name ends. The
 * command is wrapped in parentheses and may itself contain spaces or parens.
 */
export function parseProcessStat(raw: string): ParsedProcessStat | null {
  const open = raw.indexOf('(')
  const close = raw.lastIndexOf(')')
  if (open < 0 || close <= open) return null
  const pid = Number.parseInt(raw.slice(0, open).trim(), 10)
  const name = raw.slice(open + 1, close)
  const fields = raw
    .slice(close + 1)
    .trim()
    .split(/\s+/)
  if (!Number.isInteger(pid) || pid <= 0 || fields.length < 22) return null
  const ticks = Number(fields[11]) + Number(fields[12])
  const threads = Number(fields[17])
  const startTicks = Number(fields[19])
  const rssPages = Number(fields[21])
  if (![ticks, threads, startTicks, rssPages].every(Number.isFinite)) return null
  return {
    pid,
    name,
    state: fields[0] ?? '?',
    ticks,
    threads: Math.max(0, Math.trunc(threads)),
    startTicks: Math.max(0, Math.trunc(startTicks)),
    rssPages: Math.max(0, Math.trunc(rssPages)),
  }
}

export function processCpuPct(
  previousTicks: number | null,
  currentTicks: number,
  totalTicksDelta: number,
  logicalCores: number,
): number | null {
  if (previousTicks === null || totalTicksDelta <= 0) return null
  const delta = currentTicks - previousTicks
  if (delta < 0) return null
  const pct = (delta / totalTicksDelta) * Math.max(1, logicalCores) * 100
  return Math.round(pct * 100) / 100
}

function nextLazy(
  previous: number | null,
  current: number | null,
  elapsedMs: number,
): number | null {
  if (current === null) return previous
  if (previous === null) return current
  const alpha = 1 - 2 ** (-Math.max(1, elapsedMs) / LAZY_HALF_LIFE_MS)
  return Math.round((previous + alpha * (current - previous)) * 100) / 100
}

function cpuTotalFromProcStat(raw: string): { total: ProcStat | null; btime: number | null } {
  let total: ProcStat | null = null
  let btime: number | null = null
  for (const line of raw.split('\n')) {
    if (line.startsWith('cpu ')) {
      total = parseProcStatLine(line)?.times ?? null
    } else if (line.startsWith('btime ')) {
      const value = Number.parseInt(line.slice(6).trim(), 10)
      if (Number.isFinite(value)) btime = value
    }
  }
  return { total, btime }
}

async function detectPageSize(): Promise<number> {
  try {
    const [statm, status] = await Promise.all([
      readFile('/proc/self/statm', 'utf8'),
      readFile('/proc/self/status', 'utf8'),
    ])
    const residentPages = Number(statm.trim().split(/\s+/)[1])
    const match = status.match(/^VmRSS:\s+(\d+)\s+kB/m)
    const rssBytes = match ? Number(match[1]) * 1024 : 0
    if (residentPages > 0 && rssBytes > 0) {
      const size = Math.round(rssBytes / residentPages)
      if (size >= 1024 && size <= 65_536) return size
    }
  } catch {}
  return 4096
}

export class ProcessCollector {
  private counters = new Map<string, ProcessCounters>()
  private cpuTotal: ProcStat | null = null
  private pageSize: number | null = null
  private logicalCores = 1

  async collect(): Promise<ProcessCollection> {
    const observedAt = Date.now()
    const stat = await readFile('/proc/stat', 'utf8')
    const { total, btime } = cpuTotalFromProcStat(stat)
    this.logicalCores = Math.max(
      1,
      stat.split('\n').filter((line) => /^cpu\d+\s/.test(line)).length,
    )
    const totalDelta = this.cpuTotal && total ? totalCpu(total) - totalCpu(this.cpuTotal) : 0
    this.cpuTotal = total
    if (this.pageSize === null) this.pageSize = await detectPageSize()

    const entries = await readdir('/proc', { withFileTypes: true })
    const pids = entries
      .filter((entry) => entry.isDirectory() && /^\d+$/.test(entry.name))
      .map((entry) => Number(entry.name))
    const totalProcessCount = pids.length

    const parsed = await Promise.all(
      pids.map(async (pid) => {
        try {
          const raw = await readFile(`/proc/${pid}/stat`, 'utf8')
          const process = parseProcessStat(raw)
          if (!process) return null
          let command = process.name
          try {
            const executable = await readlink(`/proc/${pid}/exe`)
            const base = basename(executable).replace(/ \(deleted\)$/, '')
            if (base) command = base
          } catch {}
          return { process, command }
        } catch {
          return null
        }
      }),
    )

    const totalMemoryBytes = await totalMemory()
    const seen = new Set<string>()
    const processes: ProcessSample[] = []
    for (const entry of parsed) {
      if (!entry) continue
      const { process, command } = entry
      const key = `${process.pid}:${process.startTicks}`
      seen.add(key)
      const previous = this.counters.get(key) ?? null
      const cpuPct = processCpuPct(
        previous?.ticks ?? null,
        process.ticks,
        totalDelta,
        this.logicalCores,
      )
      const lazyPct = nextLazy(
        previous?.lazyPct ?? null,
        cpuPct,
        previous ? observedAt - previous.observedAt : 0,
      )
      this.counters.set(key, {
        ticks: process.ticks,
        observedAt,
        lazyPct: lazyPct ?? previous?.lazyPct ?? null,
      })
      const memoryBytes = process.rssPages * (this.pageSize ?? 4096)
      processes.push({
        pid: process.pid,
        startedAt: btime ? btime * 1000 + process.startTicks * (1000 / USER_HZ) : 0,
        name: process.name.slice(0, 128),
        command: command.slice(0, 256),
        state: process.state,
        threads: process.threads,
        cpuPct,
        cpuLazyPct: lazyPct,
        memoryBytes,
        memoryPct: totalMemoryBytes
          ? Math.min(100, Math.round((memoryBytes / totalMemoryBytes) * 10_000) / 100)
          : 0,
      })
    }
    for (const key of this.counters.keys()) if (!seen.has(key)) this.counters.delete(key)

    const selected = new Map<string, ProcessSample>()
    const byCpu = [...processes].sort(
      (a, b) => (b.cpuPct ?? -1) - (a.cpuPct ?? -1) || b.memoryBytes - a.memoryBytes,
    )
    for (const process of byCpu.slice(0, MAX_PER_RANKING)) {
      selected.set(`${process.pid}:${process.startedAt}`, process)
    }
    const byMemory = [...processes].sort((a, b) => b.memoryBytes - a.memoryBytes)
    for (const process of byMemory.slice(0, MAX_PER_RANKING)) {
      selected.set(`${process.pid}:${process.startedAt}`, process)
    }
    return {
      observedAt,
      totalProcessCount,
      processes: [...selected.values()]
        .sort((a, b) => (b.cpuPct ?? -1) - (a.cpuPct ?? -1) || b.memoryBytes - a.memoryBytes)
        .slice(0, MAX_PROCESSES),
    }
  }
}

async function totalMemory(): Promise<number> {
  try {
    const raw = await readFile('/proc/meminfo', 'utf8')
    const match = raw.match(/^MemTotal:\s+(\d+)\s+kB/m)
    return match ? Number(match[1]) * 1024 : 0
  } catch {
    return 0
  }
}

const sharedCollector = new ProcessCollector()

export function collectProcesses(): Promise<ProcessCollection> {
  return sharedCollector.collect()
}
