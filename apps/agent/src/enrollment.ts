import { hostname } from 'node:os'
import { collectHardware, collectSystem, hardwareSummary } from '@monitoring/collectors'
import { type EnrollmentRequest, EnrollmentResponseSchema } from '@monitoring/protocol'
import { PROTOCOL_VERSION } from '@monitoring/shared'
import type { AgentConfig } from './config.ts'
import { saveConfig } from './config.ts'
import { AGENT_VERSION } from './version.ts'

export function httpBaseFromServerUrl(serverUrl: string): string {
  const url = new URL(serverUrl)
  if (url.protocol === 'ws:') url.protocol = 'http:'
  if (url.protocol === 'wss:') url.protocol = 'https:'
  url.pathname = ''
  url.search = ''
  url.hash = ''
  return url.toString().replace(/\/$/, '')
}

export function websocketUrl(serverUrl: string): string {
  const url = new URL(serverUrl)
  if (url.protocol === 'http:') url.protocol = 'ws:'
  if (url.protocol === 'https:') url.protocol = 'wss:'
  if (!url.pathname || url.pathname === '/') url.pathname = '/ws/agent'
  return url.toString()
}

export async function enrollAgent(config: AgentConfig, configPath: string): Promise<AgentConfig> {
  if (!config.enrollmentToken) throw new Error('Enrollment token missing')
  const [system, hardware] = await Promise.all([collectSystem(), collectHardware()])
  const request: EnrollmentRequest = {
    token: config.enrollmentToken,
    ...(config.machineId ? { machineId: config.machineId } : {}),
    hostname: system.hostname || hostname(),
    os: system.distribution,
    osVersion: system.distributionVersion,
    kernel: system.kernel,
    arch: system.arch,
    agentVersion: AGENT_VERSION,
    protocolVersion: PROTOCOL_VERSION,
    hardwareSummary: JSON.stringify(hardwareSummary(hardware)),
    bootId: null,
  }
  const response = await fetch(`${httpBaseFromServerUrl(config.serverUrl)}/api/v1/agents/enroll`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': `monitoring-agent/${AGENT_VERSION}`,
    },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(20_000),
    tls: config.allowInsecureTls ? { rejectUnauthorized: false } : undefined,
  } as RequestInit)
  const payload = (await response.json().catch(() => null)) as {
    error?: { message?: string }
  } | null
  if (!response.ok) {
    throw new Error(
      `Enrollment failed (${response.status}): ${payload?.error?.message ?? response.statusText}`,
    )
  }
  const result = EnrollmentResponseSchema.safeParse(payload)
  if (!result.success) {
    throw new Error('Enrollment response was invalid')
  }
  const updated: AgentConfig = {
    ...config,
    machineId: result.data.machineId,
    credential: result.data.credential,
  }
  delete updated.enrollmentToken
  saveConfig(configPath, updated)
  return updated
}
