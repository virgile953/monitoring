import type { CpuSample } from '@monitoring/protocol'
import {
  cpuUsage,
  type ProcStat,
  parseProcStatLine,
  readText,
  readTrimmed,
  totalCpu,
} from './linux.ts'

interface CpuState {
  total: ProcStat | null
  cores: Map<string, ProcStat>
}

const state: CpuState = { total: null, cores: new Map() }

export async function collectCpu(): Promise<CpuSample> {
  const stat = (await readText('/proc/stat')) ?? ''
  let total: ProcStat | null = null
  const cores = new Map<string, ProcStat>()
  for (const line of stat.split('\n')) {
    if (!line.startsWith('cpu')) continue
    const parsed = parseProcStatLine(line)
    if (!parsed) continue
    if (parsed.name === 'cpu') total = parsed.times
    else cores.set(parsed.name, parsed.times)
  }
  const load = ((await readTrimmed('/proc/loadavg')) ?? '').split(/\s+/).map(Number)
  const cpuinfo = (await readText('/proc/cpuinfo')) ?? ''
  let frequencySum = 0
  let frequencyCount = 0
  let physicalCores = 0
  let logicalCores = 0
  const coreKeys = new Set<string>()
  for (const line of cpuinfo.split('\n')) {
    const [rawKey, rawValue] = line.split(':')
    const key = rawKey?.trim()
    if (key === 'cpu MHz' && rawValue) {
      const value = Number(rawValue.trim())
      if (Number.isFinite(value)) {
        frequencySum += value
        frequencyCount += 1
      }
    }
    if (key === 'processor') logicalCores += 1
    if (key === 'physical id' || key === 'core id') {
      const value = rawValue?.trim() ?? ''
      if (key === 'core id') coreKeys.add(value)
    }
  }
  physicalCores = coreKeys.size || logicalCores
  const usage = total && state.total ? cpuUsage(state.total, total) : null
  const perCorePct: Array<number | null> = []
  for (const [name, times] of cores) {
    const previous = state.cores.get(name)
    perCorePct.push(previous ? cpuUsage(previous, times) : null)
  }
  const previousTotal = state.total
  const previousCores = new Map(state.cores)
  state.total = total
  state.cores = cores
  const delta = total && previousTotal ? totalCpu(total) - totalCpu(previousTotal) : 0
  const active = (times: ProcStat) =>
    times.user + times.nice + times.system + times.irq + times.softirq
  const currentTimes = total ?? {
    user: 0,
    nice: 0,
    system: 0,
    idle: 0,
    iowait: 0,
    irq: 0,
    softirq: 0,
    steal: 0,
  }
  const previousTimes = previousTotal ?? currentTimes
  const denominator = delta > 0 ? delta : 1
  const percentOfDelta = (current: number, previous: number) =>
    delta > 0 ? Math.max(0, Math.min(100, ((current - previous) / denominator) * 100)) : 0
  void active
  void previousCores
  return {
    usagePct: usage ?? 0,
    userPct: percentOfDelta(
      currentTimes.user + currentTimes.nice,
      previousTimes.user + previousTimes.nice,
    ),
    systemPct: percentOfDelta(
      currentTimes.system + currentTimes.irq + currentTimes.softirq,
      previousTimes.system + previousTimes.irq + previousTimes.softirq,
    ),
    idlePct: percentOfDelta(currentTimes.idle, previousTimes.idle),
    iowaitPct: percentOfDelta(currentTimes.iowait, previousTimes.iowait),
    stealPct: percentOfDelta(currentTimes.steal, previousTimes.steal),
    perCorePct,
    load1: Number.isFinite(load[0]) ? (load[0] ?? null) : null,
    load5: Number.isFinite(load[1]) ? (load[1] ?? null) : null,
    load15: Number.isFinite(load[2]) ? (load[2] ?? null) : null,
    frequencyMhz: frequencyCount ? frequencySum / frequencyCount : null,
    temperatureMaxC: null,
    physicalCores,
    logicalCores: logicalCores || cores.size,
  }
}
