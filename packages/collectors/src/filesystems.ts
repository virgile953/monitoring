import { statfsSync } from 'node:fs'
import type { FilesystemSample } from '@monitoring/protocol'
import { readText } from './linux.ts'

const EXCLUDED_TYPES = new Set([
  'proc',
  'sysfs',
  'devtmpfs',
  'devpts',
  'tmpfs',
  'cgroup',
  'cgroup2',
  'pstore',
  'securityfs',
  'debugfs',
  'tracefs',
  'configfs',
  'fusectl',
  'mqueue',
  'hugetlbfs',
  'autofs',
  'binfmt_misc',
  'bpf',
  'efivarfs',
  'ramfs',
  'nsfs',
  'squashfs',
  'overlay',
  'fuse.lxcfs',
  'rpc_pipefs',
  'nfsd',
  'selinuxfs',
])

export interface FilesystemOptions {
  excludeMounts?: string[]
  excludeTypes?: string[]
}

export async function collectFilesystems(
  options: FilesystemOptions = {},
): Promise<FilesystemSample[]> {
  const mounts = (await readText('/proc/self/mounts')) ?? ''
  const excludedMounts = new Set(options.excludeMounts ?? [])
  const excludedTypes = new Set([...EXCLUDED_TYPES, ...(options.excludeTypes ?? [])])
  const seen = new Set<string>()
  const samples: FilesystemSample[] = []
  for (const line of mounts.split('\n')) {
    const [rawDevice, rawMount, rawType, rawOptions] = line.split(' ')
    if (!rawDevice || !rawMount || !rawType) continue
    const device = unescapeMount(rawDevice)
    const mount = unescapeMount(rawMount)
    const fsType = rawType
    if (excludedTypes.has(fsType)) continue
    if (excludedMounts.has(mount)) continue
    if (mount.startsWith('/snap/') || mount.startsWith('/var/lib/docker/')) continue
    if (fsType.startsWith('fuse.') && fsType !== 'fuse.mergerfs') continue
    let stats: ReturnType<typeof statfsSync>
    try {
      stats = statfsSync(mount)
    } catch {
      continue
    }
    const total = stats.blocks * stats.bsize
    if (total === 0) continue
    const available = stats.bavail * stats.bsize
    const free = stats.bfree * stats.bsize
    const key = `${device}:${fsType}:${total}`
    if (seen.has(key)) continue
    seen.add(key)
    const readOnly = (rawOptions ?? '').split(',').includes('ro')
    samples.push({
      mount,
      fsType,
      device,
      totalBytes: total,
      usedBytes: Math.max(0, total - free),
      availableBytes: available,
      readOnly,
    })
  }
  return samples
}

function unescapeMount(value: string): string {
  return value.replace(/\\([0-7]{3})/g, (_, code: string) =>
    String.fromCharCode(Number.parseInt(code, 8)),
  )
}
