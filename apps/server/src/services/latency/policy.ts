import { isIP } from 'node:net'
import { isPrivateAddress } from '../../auth/security.ts'
import { LatencyError } from './errors.ts'

const BLOCKED_TARGETS = new Set([
  '169.254.169.254',
  '100.100.100.200',
  'metadata.google.internal',
  'fd00:ec2::254',
])

const TRANSPORTS = ['tailscale', 'lan', 'private', 'public'] as const
const METHODS = ['icmp', 'tcp', 'tailscale'] as const

export interface TargetValidationInput {
  sourceMachineId: string
  targetMachineId: string
  transport: string
  address: string
  method: string
  port?: number | null
}

export interface ValidatedTarget {
  transport: string
  method: string
  address: string
  port: number | null
}

/**
 * Validate the transport-independent target fields. Machine existence and
 * address ownership are checked by the service because they require database
 * reads.
 */
export function validateTargetInput(input: TargetValidationInput): ValidatedTarget {
  if (input.sourceMachineId === input.targetMachineId) {
    throw new LatencyError('invalid_target', 'Source and target must differ')
  }
  if (!TRANSPORTS.includes(input.transport as (typeof TRANSPORTS)[number])) {
    throw new LatencyError('invalid_transport', 'Invalid network transport')
  }
  if (!METHODS.includes(input.method as (typeof METHODS)[number])) {
    throw new LatencyError('invalid_method', 'Invalid measurement method')
  }
  if (!isIP(input.address)) {
    throw new LatencyError('invalid_address', 'Address must be a literal IP')
  }
  if (BLOCKED_TARGETS.has(input.address.toLowerCase())) {
    throw new LatencyError('blocked_target', 'This address is not permitted', 403)
  }
  if (input.transport !== 'public' && !isPrivateAddress(input.address)) {
    throw new LatencyError('address_not_private', 'Private transports require a private address')
  }
  if (input.transport === 'tailscale' && !isTailscaleAddress(input.address)) {
    throw new LatencyError(
      'address_not_tailscale',
      'Tailscale transport requires a tailnet address',
    )
  }
  if (input.method === 'tcp') {
    if (!input.port || input.port < 1 || input.port > 65535) {
      throw new LatencyError('invalid_port', 'TCP measurements require an authorized port')
    }
  } else if (input.port) {
    throw new LatencyError('invalid_port', 'Only TCP measurements accept a port')
  }
  return {
    transport: input.transport,
    method: input.method,
    address: input.address,
    port: input.method === 'tcp' ? (input.port ?? null) : null,
  }
}

export function isEligibleMachine(machine: {
  monitoringEnabled: boolean
  status: string
}): boolean {
  return (
    machine.monitoringEnabled &&
    machine.status !== 'pending' &&
    machine.status !== 'disabled' &&
    machine.status !== 'maintenance'
  )
}

export function isExpectedOffline(availabilityPolicy: string): boolean {
  return (
    availabilityPolicy !== 'always-online' &&
    availabilityPolicy !== 'scheduled' &&
    availabilityPolicy !== 'maintenance'
  )
}

export function staleAfterMs(intervalSeconds: number): number {
  return Math.max(180_000, intervalSeconds * 3_000)
}

export function latencyResolution(requested: string | undefined, span: number): string {
  if (requested && requested !== 'auto') return requested
  if (span <= 6 * 3_600_000) return 'raw'
  if (span <= 2 * 86_400_000) return '5m'
  if (span <= 30 * 86_400_000) return '1h'
  return '1d'
}

export function isTailscaleAddress(address: string): boolean {
  if (address.startsWith('100.')) {
    const second = Number(address.split('.')[1])
    return second >= 64 && second <= 127
  }
  return address.toLowerCase().startsWith('fd7a:115c:a1e0:')
}

export function tailscaleIpv4(address: string): string | null {
  if (!address || isIP(address) !== 4) return null
  if (!isTailscaleAddress(address)) return null
  if (BLOCKED_TARGETS.has(address.toLowerCase())) return null
  return address
}

export function offsetFor(source: string, target: string): number {
  let hash = 0
  for (const char of `${source}:${target}`) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return hash % 3600
}
