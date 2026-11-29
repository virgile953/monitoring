import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DEFAULT_COLLECTION_INTERVALS, INTERVAL_BOUNDS } from '@monitoring/shared'
import { z } from 'zod'

export const AgentConfigSchema = z.object({
  serverUrl: z.string().min(1),
  machineId: z.string().min(1).optional(),
  credential: z.string().min(20).optional(),
  enrollmentToken: z.string().min(8).optional(),
  dataDir: z.string().min(1).default('/var/lib/monitoring-agent'),
  intervals: z.record(z.string(), z.number().int().positive()).optional(),
  enabledCollectors: z.array(z.string()).optional(),
  monitoredServices: z.array(z.string()).optional(),
  accountingInterfaces: z.array(z.string()).optional(),
  dockerEnabled: z.boolean().default(true),
  updatesEnabled: z.boolean().default(true),
  allowInsecureTls: z.boolean().default(false),
  bufferLimit: z.number().int().min(30).max(20_000).default(720),
  logLevel: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
})

export type AgentConfig = z.infer<typeof AgentConfigSchema>

export function configPathFromArgs(argv: string[]): string {
  const index = argv.indexOf('--config')
  if (index >= 0 && argv[index + 1]) return resolve(argv[index + 1] as string)
  return resolve(process.env.AGENT_CONFIG ?? '/etc/monitoring-agent/agent.json')
}

export function loadConfig(path: string): AgentConfig {
  if (!existsSync(path)) {
    throw new Error(
      `Agent configuration not found at ${path}. Run the installer or provide --config.`,
    )
  }
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new Error(`Unable to read agent configuration: ${(error as Error).message}`)
  }
  const parsed = AgentConfigSchema.safeParse(raw)
  if (!parsed.success) {
    throw new Error(
      `Invalid agent configuration: ${parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join(', ')}`,
    )
  }
  if (!parsed.data.machineId && !parsed.data.enrollmentToken) {
    throw new Error('Agent configuration requires machineId/credential or an enrollmentToken')
  }
  if (parsed.data.machineId && !parsed.data.credential && !parsed.data.enrollmentToken) {
    throw new Error('Agent configuration has machineId but no credential or enrollment token')
  }
  return parsed.data
}

export function saveConfig(path: string, config: AgentConfig): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.tmp-${process.pid}`
  writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
  renameSync(temporary, path)
  try {
    chmodSync(path, 0o600)
  } catch {
    // Filesystems without POSIX permissions (unlikely on supported platforms) still get atomic writes.
  }
}

export function collectionInterval(config: AgentConfig, key: string): number {
  const requested =
    config.intervals?.[key] ??
    DEFAULT_COLLECTION_INTERVALS[key as keyof typeof DEFAULT_COLLECTION_INTERVALS] ??
    30_000
  return Math.min(Math.max(requested, INTERVAL_BOUNDS.min), INTERVAL_BOUNDS.max)
}

export function heartbeatInterval(config: AgentConfig): number {
  const requested = config.intervals?.heartbeat ?? DEFAULT_COLLECTION_INTERVALS.heartbeat
  return Math.min(Math.max(requested, INTERVAL_BOUNDS.heartbeatMin), INTERVAL_BOUNDS.heartbeatMax)
}
