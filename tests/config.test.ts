import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createConfig } from '../apps/server/src/config.ts'
import { ConfigError } from '../packages/shared/src/env.ts'

function config(overrides: Parameters<typeof createConfig>[0] = {}) {
  return createConfig({
    env: 'test',
    isProduction: false,
    appUrl: 'http://127.0.0.1:3000',
    agentPublicUrl: 'ws://127.0.0.1:3001',
    ...overrides,
  })
}

describe('configuration validation', () => {
  test('accepts a consistent development configuration', () => {
    const value = config()
    expect(value.appPort).toBe(3000)
    expect(value.agentPort).toBe(3001)
  })

  test('rejects out-of-range and duplicate ports', () => {
    expect(() => config({ appPort: 0 })).toThrow(ConfigError)
    expect(() => config({ appPort: 70_000 })).toThrow(ConfigError)
    expect(() => config({ appPort: 3001 })).toThrow(/must differ/)
  })

  test('rejects relative or unsupported URLs', () => {
    expect(() => config({ appUrl: 'localhost:3000' })).toThrow(ConfigError)
    expect(() => config({ appUrl: 'ftp://example.com' })).toThrow(ConfigError)
    expect(() => config({ agentPublicUrl: 'agents.example.com' })).toThrow(ConfigError)
  })

  test('rejects an unknown log level', () => {
    expect(() => config({ logLevel: 'verbose' as never })).toThrow(/LOG_LEVEL/)
  })

  test('rejects a short administrator password', () => {
    expect(() => config({ adminPassword: 'short' })).toThrow(/ADMIN_PASSWORD/)
  })

  test('rejects a database path that is a directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'monitoring-config-'))
    try {
      expect(() => config({ databasePath: dir })).toThrow(/DATABASE_PATH/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('rejects a data directory that is a file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'monitoring-config-'))
    const file = join(dir, 'data')
    writeFileSync(file, 'not a directory')
    try {
      expect(() => config({ dataDir: file })).toThrow(/DATA_DIR/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('rejects demonstration mode in production', () => {
    expect(() =>
      config({
        env: 'production',
        isProduction: true,
        appUrl: 'https://monitor.example.com',
        demoMode: true,
      }),
    ).toThrow(/DEMO_MODE/)
  })
})
