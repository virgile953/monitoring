import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nativeDataRoot } from '../apps/server/src/installation.ts'

test('native roots preserve legacy state and reject ambiguity', () => {
  const base = mkdtempSync(join(tmpdir(), 'layouts-'))
  try {
    expect(nativeDataRoot(base)).toBe(join(base, 'rackonte'))
    for (const name of ['monitoring', 'rackonte']) {
      mkdirSync(join(base, name))
      writeFileSync(join(base, name, 'monitoring.sqlite'), 'existing')
      if (name === 'monitoring') expect(nativeDataRoot(base)).toBe(join(base, name))
    }
    expect(() => nativeDataRoot(base)).toThrow('Both')
  } finally {
    rmSync(base, { recursive: true })
  }
})
