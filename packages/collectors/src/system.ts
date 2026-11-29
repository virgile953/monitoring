import { readdir } from 'node:fs/promises'
import os from 'node:os'
import type { SystemInventory } from '@monitoring/protocol'
import { readNumber, readText, readTrimmed } from './linux.ts'

export async function collectSystem(): Promise<SystemInventory> {
  const osRelease = parseOsRelease((await readText('/etc/os-release')) ?? '')
  const uptime = await readNumber('/proc/uptime')
  const bootTime = uptime !== null ? Date.now() - uptime * 1000 : null
  let processCount = 0
  try {
    const entries = await readdir('/proc')
    processCount = entries.filter((entry) => /^\d+$/.test(entry)).length
  } catch {}
  return {
    hostname: os.hostname(),
    distribution: osRelease.NAME ?? 'Linux',
    distributionVersion: osRelease.VERSION_ID ?? osRelease.VERSION ?? '',
    kernel: os.release(),
    arch: os.arch() === 'x64' ? 'x86_64' : os.arch() === 'arm64' ? 'aarch64' : os.arch(),
    bootTime,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? null,
    processCount,
  }
}

export function parseOsRelease(raw: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const line of raw.split('\n')) {
    const match = /^([A-Z_]+)=(.*)$/.exec(line.trim())
    if (!match?.[1]) continue
    let value = match[2] ?? ''
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    result[match[1]] = value
  }
  return result
}

export async function collectBootId(): Promise<string> {
  return (await readTrimmed('/proc/sys/kernel/random/boot_id')) ?? 'unknown-boot'
}
