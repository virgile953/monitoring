import type { InterfaceClassification } from './constants.ts'

export interface InterfaceHints {
  name: string
  kind?: string
  isPhysical?: boolean
  hasWirelessExtension?: boolean
}

export function classifyInterface(
  name: string,
  hints: Omit<InterfaceHints, 'name'> = {},
): InterfaceClassification {
  if (hints.kind === 'bridge') return 'bridge'
  if (name === 'lo') return 'loopback'
  if (name === 'tailscale0' || name.startsWith('tailscale') || name.startsWith('ts')) {
    return 'tailscale'
  }
  if (name.startsWith('docker') || name.startsWith('br-') || name.startsWith('veth'))
    return 'docker'
  if (name.startsWith('virbr') || name.startsWith('vmnet') || name.startsWith('lxc'))
    return 'virtual'
  if (name.startsWith('wg') || name.startsWith('tun') || name.startsWith('tap')) return 'tunnel'
  if (hints.hasWirelessExtension || /^(wl|wlan|wlp)/.test(name)) return 'wireless'
  if (hints.kind === 'virtual') return 'virtual'
  if (/^(eth|enp|eno|ens|enx|bond|em|eno)/.test(name) || hints.isPhysical) return 'ethernet'
  return 'unknown'
}
