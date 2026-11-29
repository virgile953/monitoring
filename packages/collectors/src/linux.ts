import { readFile } from 'node:fs/promises'

export async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

export async function readTrimmed(path: string): Promise<string | null> {
  const value = await readText(path)
  return value === null ? null : value.trim()
}

export async function readNumber(path: string): Promise<number | null> {
  const value = await readTrimmed(path)
  if (value === null || value === '') return null
  const parsed = Number.parseFloat(value.split(/\s+/)[0] ?? '')
  return Number.isFinite(parsed) ? parsed : null
}

export interface ProcStat {
  user: number
  nice: number
  system: number
  idle: number
  iowait: number
  irq: number
  softirq: number
  steal: number
}

export function parseProcStatLine(line: string): { name: string; times: ProcStat } | null {
  const parts = line.trim().split(/\s+/)
  if (parts.length < 5) return null
  const name = parts[0] ?? ''
  const values = parts.slice(1).map(Number)
  if (values.some((value) => !Number.isFinite(value))) return null
  return {
    name,
    times: {
      user: values[0] ?? 0,
      nice: values[1] ?? 0,
      system: values[2] ?? 0,
      idle: values[3] ?? 0,
      iowait: values[4] ?? 0,
      irq: values[5] ?? 0,
      softirq: values[6] ?? 0,
      steal: values[7] ?? 0,
    },
  }
}

export function totalCpu(times: ProcStat): number {
  return (
    times.user +
    times.nice +
    times.system +
    times.idle +
    times.iowait +
    times.irq +
    times.softirq +
    times.steal
  )
}

export function cpuUsage(previous: ProcStat, current: ProcStat): number | null {
  const totalDelta = totalCpu(current) - totalCpu(previous)
  if (totalDelta <= 0) return null
  const idleDelta = current.idle + current.iowait - previous.idle - previous.iowait
  const usage = ((totalDelta - idleDelta) / totalDelta) * 100
  return Math.min(100, Math.max(0, usage))
}
