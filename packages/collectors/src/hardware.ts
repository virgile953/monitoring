import { readdir } from 'node:fs/promises'
import type { GpuSample, HardwareInventory } from '@monitoring/protocol'
import { readNumber, readText, readTrimmed } from './linux.ts'
import { collectTemperatures } from './temperatures.ts'

export async function collectHardware(): Promise<HardwareInventory> {
  const cpuinfo = (await readText('/proc/cpuinfo')) ?? ''
  let cpuModel: string | null = null
  let logicalCores = 0
  const coreKeys = new Set<string>()
  let physicalId = ''
  for (const line of cpuinfo.split('\n')) {
    const [rawKey, rawValue] = line.split(':')
    const key = rawKey?.trim()
    const value = rawValue?.trim() ?? null
    if (key === 'model name' && !cpuModel) cpuModel = value
    if (key === 'processor') logicalCores += 1
    if (key === 'physical id') physicalId = value ?? ''
    if (key === 'core id' && value !== null) coreKeys.add(`${physicalId}:${value}`)
  }
  const meminfo = (await readText('/proc/meminfo')) ?? ''
  const totalMemory = Number(/^MemTotal:\s+(\d+)/m.exec(meminfo)?.[1] ?? 0) * 1024
  const temperatures = await collectTemperatures()
  const storageDevices = []
  try {
    for (const name of await readdir('/sys/block')) {
      if (/^(loop|ram|zram|dm-|md|sr|fd)/.test(name)) continue
      const model = await readTrimmed(`/sys/block/${name}/device/model`)
      const sizeSectors = await readNumber(`/sys/block/${name}/size`)
      const rotationalRaw = await readTrimmed(`/sys/block/${name}/queue/rotational`)
      storageDevices.push({
        name,
        model: model ?? null,
        sizeBytes: sizeSectors !== null ? sizeSectors * 512 : null,
        rotational: rotationalRaw === null ? null : rotationalRaw === '1',
        smartHealthy: null,
      })
    }
  } catch {}
  const virtualization = await detectVirtualization()
  return {
    cpuModel,
    physicalCores: coreKeys.size || null,
    logicalCores: logicalCores || null,
    totalMemoryBytes: totalMemory || null,
    motherboard: {
      vendor: await readTrimmed('/sys/class/dmi/id/board_vendor'),
      name: await readTrimmed('/sys/class/dmi/id/board_name'),
      version: await readTrimmed('/sys/class/dmi/id/board_version'),
    },
    bios: {
      vendor: await readTrimmed('/sys/class/dmi/id/bios_vendor'),
      version: await readTrimmed('/sys/class/dmi/id/bios_version'),
      date: await readTrimmed('/sys/class/dmi/id/bios_date'),
    },
    gpus: await collectGpuInventory(),
    storageDevices,
    thermalSensors: temperatures
      .map((entry) => entry.label)
      .filter((label): label is string => label !== null),
    virtualization,
  }
}

async function detectVirtualization(): Promise<string | null> {
  const product = await readTrimmed('/sys/class/dmi/id/product_name')
  if (
    product &&
    /kvm|vmware|virtualbox|qemu|openstack|amazon ec2|oraclecloud|google compute/i.test(product)
  ) {
    return product
  }
  const hypervisor = await readTrimmed('/sys/hypervisor/type')
  return hypervisor
}

export async function collectGpuInventory(): Promise<
  Array<{ name: string; vendor: string | null; memoryBytes: number | null; driver: string | null }>
> {
  const gpus: Array<{
    name: string
    vendor: string | null
    memoryBytes: number | null
    driver: string | null
  }> = []
  try {
    const entries = await readdir('/proc/driver/nvidia/gpus')
    for (const entry of entries) {
      const information = (await readText(`/proc/driver/nvidia/gpus/${entry}/information`)) ?? ''
      const model = /Model:\s*(.+)/.exec(information)?.[1]?.trim() ?? null
      if (model) gpus.push({ name: model, vendor: 'NVIDIA', memoryBytes: null, driver: 'nvidia' })
    }
  } catch {}
  if (!gpus.length) {
    const summary = await runNvidiaSmi([
      '--query-gpu=name,memory.total,driver_version',
      '--format=csv,noheader,nounits',
    ])
    if (summary) {
      for (const line of summary.split('\n')) {
        const [name, memoryMiB, driver] = line.split(',').map((value) => value.trim())
        if (!name) continue
        gpus.push({
          name,
          vendor: 'NVIDIA',
          memoryBytes: Number(memoryMiB) ? Number(memoryMiB) * 1024 * 1024 : null,
          driver: driver ?? null,
        })
      }
    }
  }
  if (!gpus.length) {
    try {
      const drm = await readdir('/sys/class/drm')
      for (const card of drm.filter((entry) => /^card\d+$/.test(entry))) {
        const vendor = await readTrimmed(`/sys/class/drm/${card}/device/vendor`)
        if (!vendor) continue
        gpus.push({ name: card, vendor: vendorName(vendor), memoryBytes: null, driver: null })
      }
    } catch {}
  }
  return gpus.slice(0, 16)
}

export async function collectGpus(): Promise<GpuSample[]> {
  const output = await runNvidiaSmi([
    '--query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw',
    '--format=csv,noheader,nounits',
  ])
  if (!output) return []
  const samples: GpuSample[] = []
  for (const line of output.split('\n')) {
    const parts = line.split(',').map((value) => value.trim())
    if (parts.length < 7) continue
    const number = (value: string | undefined) => {
      if (!value || value === '[N/A]') return null
      const parsed = Number(value)
      return Number.isFinite(parsed) ? parsed : null
    }
    samples.push({
      index: Number(parts[0] ?? 0),
      name: parts[1] ?? 'GPU',
      utilizationPct: number(parts[2]),
      memoryUsedBytes: number(parts[3]) !== null ? (number(parts[3]) ?? 0) * 1024 * 1024 : null,
      memoryTotalBytes: number(parts[4]) !== null ? (number(parts[4]) ?? 0) * 1024 * 1024 : null,
      temperatureC: number(parts[5]),
      powerWatts: number(parts[6]),
    })
  }
  return samples
}

async function runNvidiaSmi(args: string[]): Promise<string | null> {
  try {
    const process = Bun.spawn(['nvidia-smi', ...args], { stdout: 'pipe', stderr: 'ignore' })
    const timeout = setTimeout(() => process.kill(), 3_000)
    const output = await new Response(process.stdout).text()
    await process.exited
    clearTimeout(timeout)
    return process.exitCode === 0 ? output.trim() : null
  } catch {
    return null
  }
}

function vendorName(vendor: string): string | null {
  if (vendor === '0x10de') return 'NVIDIA'
  if (vendor === '0x1002' || vendor === '0x1022') return 'AMD'
  if (vendor === '0x8086') return 'Intel'
  return null
}

export function hardwareSummary(hardware: HardwareInventory) {
  return {
    cpuModel: hardware.cpuModel ?? null,
    physicalCores: hardware.physicalCores ?? null,
    logicalCores: hardware.logicalCores ?? null,
    totalMemoryBytes: hardware.totalMemoryBytes ?? null,
  }
}
