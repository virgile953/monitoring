export class ConfigError extends Error {
  override name = 'ConfigError'
}

export function envString(name: string, fallback?: string): string {
  const value = Bun.env[name]
  if (value === undefined || value === '') {
    if (fallback !== undefined) return fallback
    throw new ConfigError(`Missing required environment variable ${name}`)
  }
  return value
}

export function optionalEnv(name: string): string | undefined {
  const value = Bun.env[name]
  return value === undefined || value === '' ? undefined : value
}

export function envInt(name: string, fallback?: number): number {
  const raw = Bun.env[name]
  if (raw === undefined || raw === '') {
    if (fallback !== undefined) return fallback
    throw new ConfigError(`Missing required environment variable ${name}`)
  }
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed))
    throw new ConfigError(`Environment variable ${name} must be an integer`)
  return parsed
}

export function envBool(name: string, fallback = false): boolean {
  const raw = Bun.env[name]
  if (raw === undefined || raw === '') return fallback
  return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase())
}

export function isProduction(): boolean {
  return Bun.env.NODE_ENV === 'production'
}

export function requireSecret(name: string, minLength = 32): string {
  const value = optionalEnv(name)
  if (!value || value.length < minLength) {
    throw new ConfigError(`${name} must be set to at least ${minLength} characters`)
  }
  return value
}

export function parseCommaList(value: string | undefined): string[] {
  if (!value) return []
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}
