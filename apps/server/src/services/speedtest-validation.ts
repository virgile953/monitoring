import { BlockList, isIP } from 'node:net'

const MAX_HOST_LENGTH = 253

/**
 * Host syntax used by both custom targets and the registry. It never accepts a
 * scheme, path, whitespace or a leading dash, so values cannot become shell or
 * iperf3 options.
 */
export function validSpeedtestHost(host: string): boolean {
  if (!host || host.length > MAX_HOST_LENGTH) return false
  if (host !== host.trim() || /\s/.test(host)) return false
  if (isIP(host)) return true
  if (host.startsWith('-') || host.endsWith('.')) return false
  return host.split('.').every((label) => {
    if (!label || label.length > 63) return false
    if (label.startsWith('-') || label.endsWith('-')) return false
    return /^[a-zA-Z0-9-]+$/.test(label)
  })
}

const blockedHostnames = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
  'instance-data',
  'instance-data.ec2.internal',
])

export function blockedSpeedtestHostname(host: string): boolean {
  const lower = host.trim().toLowerCase()
  return (
    blockedHostnames.has(lower) ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.home.arpa')
  )
}

const blocked = new BlockList()
blocked.addSubnet('0.0.0.0', 8, 'ipv4')
blocked.addSubnet('10.0.0.0', 8, 'ipv4')
blocked.addSubnet('100.64.0.0', 10, 'ipv4')
blocked.addSubnet('127.0.0.0', 8, 'ipv4')
blocked.addSubnet('169.254.0.0', 16, 'ipv4')
blocked.addSubnet('172.16.0.0', 12, 'ipv4')
blocked.addSubnet('192.0.0.0', 24, 'ipv4')
blocked.addSubnet('192.0.2.0', 24, 'ipv4')
blocked.addSubnet('192.168.0.0', 16, 'ipv4')
blocked.addSubnet('198.18.0.0', 15, 'ipv4')
blocked.addSubnet('198.51.100.0', 24, 'ipv4')
blocked.addSubnet('203.0.113.0', 24, 'ipv4')
blocked.addSubnet('224.0.0.0', 4, 'ipv4')
blocked.addSubnet('240.0.0.0', 4, 'ipv4')
blocked.addAddress('255.255.255.255', 'ipv4')
blocked.addAddress('::', 'ipv6')
blocked.addAddress('::1', 'ipv6')
blocked.addSubnet('fc00::', 7, 'ipv6')
blocked.addSubnet('fe80::', 10, 'ipv6')
blocked.addSubnet('ff00::', 8, 'ipv6')
blocked.addSubnet('2001:db8::', 32, 'ipv6')

/** True for loopback, link-local, private, CGNAT, multicast and metadata ranges. */
const CLOUD_METADATA_ADDRESSES = new Set([
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  'fd00:ec2::254',
])

/** Cloud instance metadata endpoints must never be reachable through a speedtest. */
export function cloudMetadataAddress(address: string): boolean {
  const normalized = address
    .trim()
    .toLowerCase()
    .replace(/^::ffff:/, '')
  return CLOUD_METADATA_ADDRESSES.has(normalized)
}

export function privateOrReservedAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return blocked.check(address, 'ipv4')
  if (family === 6) {
    if (address.toLowerCase().startsWith('::ffff:')) {
      const mapped = address.slice('::ffff:'.length)
      if (isIP(mapped) === 4) return privateOrReservedAddress(mapped)
    }
    return blocked.check(address, 'ipv6')
  }
  return true
}

function parseCidr(cidr: string): { address: string; prefix: number; family: 4 | 6 } | null {
  const [address, prefixText, ...rest] = cidr.trim().split('/')
  if (!address || rest.length > 0) return null
  const family = isIP(address)
  if (family !== 4 && family !== 6) return null
  const prefix = prefixText === undefined ? (family === 4 ? 32 : 128) : Number(prefixText)
  const maximum = family === 4 ? 32 : 128
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > maximum) return null
  return { address, prefix, family }
}

export function validCidrList(cidrs: readonly string[]): boolean {
  return cidrs.every((cidr) => parseCidr(cidr) !== null)
}

export function addressInCidrs(address: string, cidrs: readonly string[]): boolean {
  const family = isIP(address)
  if (!family) return false
  const list = new BlockList()
  for (const cidr of cidrs) {
    const parsed = parseCidr(cidr)
    if (!parsed || parsed.family !== family) continue
    list.addSubnet(parsed.address, parsed.prefix, family === 4 ? 'ipv4' : 'ipv6')
  }
  return list.check(address, family === 4 ? 'ipv4' : 'ipv6')
}

export interface TargetPolicy {
  allowPrivateTargets: boolean
  trustedPrivateCidrs: string[]
  classification?: 'public' | 'trusted-private'
}

export function checkTargetAddress(address: string, policy: TargetPolicy): string | null {
  if (!isIP(address)) return 'Target did not resolve to an IP address'
  if (cloudMetadataAddress(address)) {
    return `Target address ${address} is a cloud metadata endpoint and is never allowed`
  }
  if (!privateOrReservedAddress(address)) return null
  if (!policy.allowPrivateTargets) {
    return `Target address ${address} is private or reserved; enable trusted private targets to allow it`
  }
  if (
    policy.trustedPrivateCidrs.length > 0 &&
    !addressInCidrs(address, policy.trustedPrivateCidrs)
  ) {
    return `Target address ${address} is outside the configured trusted private ranges`
  }
  return null
}

export function checkTargetHostSyntax(host: string, policy: TargetPolicy): string | null {
  if (!validSpeedtestHost(host)) return 'Target must be a valid hostname or IP address'
  if (blockedSpeedtestHostname(host)) {
    return 'Target hostname is a local or metadata endpoint and is not allowed'
  }
  if (isIP(host)) return checkTargetAddress(host, policy)
  return null
}
