#!/usr/bin/env bun
/**
 * Verifies that every Go source file is gofmt-clean. Reports the offending
 * files so contributors know exactly what to run `gofmt -w` on.
 */
import { join } from 'node:path'

const moduleDir = process.argv[2] ?? 'apps/agent-go'
const glob = new Bun.Glob('**/*.go')
const files = Array.from(glob.scanSync({ cwd: join(process.cwd(), moduleDir) }))
  .filter((file) => !file.startsWith('dist/'))
  .sort()
  .map((file) => join(moduleDir, file))

if (files.length === 0) {
  console.error(`No Go sources found in ${moduleDir}.`)
  process.exit(1)
}

const result = Bun.spawnSync(['gofmt', '-l', ...files], {
  stdout: 'pipe',
  stderr: 'inherit',
})
const output = result.stdout.toString().trim()
if (result.exitCode !== 0) process.exit(result.exitCode ?? 1)
if (output) {
  console.error('gofmt required for:')
  console.error(output)
  console.error('Run: gofmt -w <file>')
  process.exit(1)
}
console.log(`gofmt clean (${files.length} files)`)
