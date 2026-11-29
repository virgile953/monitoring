import { existsSync } from 'node:fs'
import http from 'node:http'
import type { Container, Service, Updates } from '@monitoring/protocol'

interface DockerContainer {
  Id: string
  Names?: string[]
  Image?: string
  State?: string
  Status?: string
  Created?: number
  Labels?: Record<string, string>
}

interface DockerStats {
  read?: string
  preread?: string
  cpu_stats?: {
    cpu_usage?: { total_usage?: number }
    system_cpu_usage?: number
    online_cpus?: number
  }
  precpu_stats?: {
    cpu_usage?: { total_usage?: number }
    system_cpu_usage?: number
  }
  memory_stats?: { usage?: number; limit?: number; stats?: Record<string, number> }
  networks?: Record<string, { rx_bytes?: number; tx_bytes?: number }>
  blkio_stats?: { io_service_bytes_recursive?: Array<{ op?: string; value?: number }> }
}

const previousStats = new Map<string, { cpu: number; system: number }>()

export function dockerSocketPath(): string {
  return process.env.DOCKER_SOCKET || '/var/run/docker.sock'
}

export async function dockerAvailable(): Promise<boolean> {
  if (existsSync(dockerSocketPath())) return true
  return Boolean(process.env.DOCKER_HOST?.startsWith('unix://'))
}

export async function collectContainers(): Promise<Container[]> {
  if (!(await dockerAvailable())) return []
  const list = await dockerRequest<DockerContainer[]>('/containers/json?all=1')
  const containers: Container[] = []
  for (const item of list) {
    let stats: DockerStats | null = null
    if (item.State === 'running') {
      try {
        stats = await dockerRequest<DockerStats>(
          `/containers/${encodeURIComponent(item.Id)}/stats?stream=false`,
          2000,
        )
      } catch {
        stats = null
      }
    }
    const health = healthFromStatus(item.Status)
    let cpuPct: number | null = null
    if (stats?.cpu_stats && stats.precpu_stats) {
      const total = stats.cpu_stats.cpu_usage?.total_usage ?? 0
      const previous = stats.precpu_stats.cpu_usage?.total_usage ?? 0
      const system = stats.cpu_stats.system_cpu_usage ?? 0
      const previousSystem = stats.precpu_stats.system_cpu_usage ?? 0
      const cpuDelta = total - previous
      const systemDelta = system - previousSystem
      const cpus = stats.cpu_stats.online_cpus ?? 1
      if (systemDelta > 0 && cpuDelta >= 0) {
        cpuPct = (cpuDelta / systemDelta) * cpus * 100
      } else {
        const prior = previousStats.get(item.Id)
        if (prior && system - prior.system > 0) {
          cpuPct = ((total - prior.cpu) / (system - prior.system)) * cpus * 100
        }
      }
      previousStats.set(item.Id, { cpu: total, system })
    }
    let memoryBytes: number | null = null
    let memoryLimitBytes: number | null = null
    if (stats?.memory_stats) {
      const usage = stats.memory_stats.usage ?? 0
      const cache = stats.memory_stats.stats?.inactive_file ?? stats.memory_stats.stats?.cache ?? 0
      memoryBytes = Math.max(0, usage - cache)
      memoryLimitBytes = stats.memory_stats.limit ?? null
    }
    let networkRxBytes: number | null = null
    let networkTxBytes: number | null = null
    if (stats?.networks) {
      networkRxBytes = Object.values(stats.networks).reduce(
        (sum, network) => sum + (network.rx_bytes ?? 0),
        0,
      )
      networkTxBytes = Object.values(stats.networks).reduce(
        (sum, network) => sum + (network.tx_bytes ?? 0),
        0,
      )
    }
    let blockReadBytes: number | null = null
    let blockWriteBytes: number | null = null
    if (stats?.blkio_stats?.io_service_bytes_recursive) {
      for (const entry of stats.blkio_stats.io_service_bytes_recursive) {
        if (entry.op === 'Read') blockReadBytes = (blockReadBytes ?? 0) + (entry.value ?? 0)
        if (entry.op === 'Write') blockWriteBytes = (blockWriteBytes ?? 0) + (entry.value ?? 0)
      }
    }
    containers.push({
      id: item.Id,
      name: (item.Names?.[0] ?? item.Id.slice(0, 12)).replace(/^\//, ''),
      image: item.Image ?? 'unknown',
      state: item.State ?? 'unknown',
      status: item.Status ?? null,
      health,
      restartCount: null,
      cpuPct: cpuPct !== null ? round(cpuPct) : null,
      memoryBytes,
      memoryLimitBytes,
      networkRxBytes,
      networkTxBytes,
      blockReadBytes,
      blockWriteBytes,
      createdAt: item.Created ? item.Created * 1000 : null,
      startedAt: null,
    })
  }
  return containers
}

function healthFromStatus(status: string | undefined): string | null {
  if (!status) return null
  if (status.includes('(healthy)')) return 'healthy'
  if (status.includes('(unhealthy)')) return 'unhealthy'
  if (status.includes('(health: starting)')) return 'starting'
  return null
}

function dockerRequest<T>(path: string, timeoutMs = 4000): Promise<T> {
  const configured = process.env.DOCKER_HOST ?? ''
  const socketPath = configured.startsWith('unix://') ? configured.slice(7) : dockerSocketPath()
  return new Promise((resolve, reject) => {
    const request = http.request(
      { socketPath, path: `/v1.44${path}`, method: 'GET', timeout: timeoutMs },
      (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => {
          body += chunk
          if (body.length > 8_000_000) {
            request.destroy(new Error('Docker response too large'))
          }
        })
        response.on('end', () => {
          if (!response.statusCode || response.statusCode >= 300) {
            reject(new Error(`Docker API responded ${response.statusCode}`))
            return
          }
          try {
            resolve(JSON.parse(body) as T)
          } catch {
            reject(new Error('Docker API returned invalid JSON'))
          }
        })
      },
    )
    request.on('timeout', () => request.destroy(new Error('Docker API timed out')))
    request.on('error', reject)
    request.end()
  })
}

export async function collectServices(selected: string[] = []): Promise<Service[]> {
  const output = await run([
    'systemctl',
    'list-units',
    '--type=service',
    '--all',
    '--no-legend',
    '--plain',
    '--no-pager',
  ])
  if (output === null) return []
  const services: Service[] = []
  for (const line of output.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const match = /^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/.exec(trimmed)
    if (!match) continue
    const name = match[1] ?? ''
    if (!name.endsWith('.service')) continue
    const loadState = match[2] ?? 'unknown'
    const activeState = match[3] ?? 'unknown'
    services.push({
      name,
      description: (match[5] ?? '').trim() || null,
      loadState,
      activeState,
      subState: match[4] ?? 'unknown',
      unitFileState: null,
      failed: activeState === 'failed',
      lastChangedAt: null,
    })
  }
  void selected
  return services.slice(0, 1000)
}

export async function collectUpdates(): Promise<Updates> {
  const checkedAt = Date.now()
  const rebootRequired = existsSync('/var/run/reboot-required')
  if (!existsSync('/usr/bin/apt-get') && !existsSync('/usr/bin/apt')) {
    return {
      pendingCount: null,
      securityCount: null,
      rebootRequired,
      checkedAt,
      detail: 'apt not detected',
    }
  }
  const output = await run(['apt-get', '-s', 'upgrade'], 45_000, {
    DEBIAN_FRONTEND: 'noninteractive',
    LC_ALL: 'C',
  })
  if (output === null) {
    return {
      pendingCount: null,
      securityCount: null,
      rebootRequired,
      checkedAt,
      detail: 'apt simulation failed',
    }
  }
  const lines = output.split('\n').filter((line) => line.startsWith('Inst '))
  const security = lines.filter((line) => /-security/.test(line))
  return {
    pendingCount: lines.length,
    securityCount: security.length,
    rebootRequired,
    checkedAt,
    detail: lines.length ? null : 'System is up to date',
  }
}

export async function collectTailscale(): Promise<
  import('@monitoring/protocol').TailscaleInfo | null
> {
  const output = await run(['tailscale', 'status', '--json'], 8_000)
  if (output === null) return null
  try {
    const status = JSON.parse(output) as {
      BackendState?: string
      Self?: {
        ID?: string
        HostName?: string
        DNSName?: string
        TailscaleIPs?: string[]
        Online?: boolean
        Relay?: string
        CurAddr?: string
      }
      Peer?: Record<string, { Online?: boolean }>
    }
    const self = status.Self
    if (!self) return null
    const peers = Object.values(status.Peer ?? {})
    return {
      installed: true,
      backendState: status.BackendState ?? null,
      nodeId: self.ID ?? null,
      hostname: self.HostName ?? null,
      dnsName: self.DNSName?.replace(/\.$/, '') ?? null,
      addresses: self.TailscaleIPs ?? [],
      online: self.Online ?? null,
      relayed: self.Relay ? true : self.CurAddr ? false : null,
      latencyMs: null,
      peersReachable: peers.length ? peers.filter((peer) => peer.Online).length : null,
    }
  } catch {
    return null
  }
}

async function run(
  command: string[],
  timeoutMs = 15_000,
  env: Record<string, string> = {},
): Promise<string | null> {
  try {
    const child = Bun.spawn(command, {
      stdout: 'pipe',
      stderr: 'ignore',
      env: { ...Bun.env, ...env },
    })
    const timer = setTimeout(() => child.kill(), timeoutMs)
    const output = await new Response(child.stdout).text()
    await child.exited
    clearTimeout(timer)
    if (child.exitCode !== 0) return null
    return output
  } catch {
    return null
  }
}

function round(value: number): number {
  return Math.round(value * 100) / 100
}
