import { afterEach, describe, expect, test } from 'bun:test'
import { ConfigError, envInt } from '../packages/shared/src/env.ts'

const original = Bun.env.MONITORING_TEST_INT

function set(value: string | undefined): void {
  if (value === undefined) delete Bun.env.MONITORING_TEST_INT
  else Bun.env.MONITORING_TEST_INT = value
}

afterEach(() => set(original))

describe('envInt', () => {
  test('parses plain and negative integers', () => {
    set('42')
    expect(envInt('MONITORING_TEST_INT')).toBe(42)
    set('-7')
    expect(envInt('MONITORING_TEST_INT')).toBe(-7)
  })

  test('uses the fallback only when unset or empty', () => {
    set(undefined)
    expect(envInt('MONITORING_TEST_INT', 5)).toBe(5)
    set('')
    expect(envInt('MONITORING_TEST_INT', 5)).toBe(5)
  })

  test('rejects partial numbers instead of truncating them', () => {
    set('12abc')
    expect(() => envInt('MONITORING_TEST_INT')).toThrow(ConfigError)
    set('1.5')
    expect(() => envInt('MONITORING_TEST_INT')).toThrow(ConfigError)
    set(' ')
    expect(() => envInt('MONITORING_TEST_INT')).toThrow(ConfigError)
  })

  test('rejects values outside the safe integer range', () => {
    set('9007199254740992')
    expect(() => envInt('MONITORING_TEST_INT')).toThrow(ConfigError)
  })
})
