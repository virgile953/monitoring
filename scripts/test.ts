#!/usr/bin/env bun
/**
 * Runs every Bun test file, including nested directories, while excluding the
 * Playwright suites (which have their own runner and fixtures).
 *
 * Bun's own glob expansion is avoided so that adding nested test directories
 * does not silently leave files undiscovered.
 */
const glob = new Bun.Glob('tests/**/*.test.ts')
const files = Array.from(glob.scanSync({ cwd: process.cwd() }))
  .filter((file) => !file.startsWith('tests/e2e/'))
  .sort()

if (files.length === 0) {
  console.error('No test files found under tests/.')
  process.exit(1)
}

const result = Bun.spawnSync(
  ['bun', 'test', '--preload', './tests/setup.ts', ...process.argv.slice(2), ...files],
  { stdout: 'inherit', stderr: 'inherit', env: Bun.env },
)
process.exit(result.exitCode ?? 1)
