#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dir, '..')
const pkg = (await Bun.file(path.join(root, 'package.json')).json()) as { version: string }
const outDir = path.join(root, 'artifacts', 'deploy')
mkdirSync(outDir, { recursive: true })
const archive = path.join(outDir, `monitoring-${pkg.version}.tar.gz`)

for (const [label, command] of [
  ['web', ['bun', 'run', 'build:web']],
  ['server', ['bun', 'run', 'build:server']],
] as const) {
  console.log(`building ${label}`)
  const child = Bun.spawn(command, { cwd: root, stdout: 'inherit', stderr: 'inherit' })
  if ((await child.exited) !== 0) process.exit(1)
}

const tar = Bun.spawn(
  [
    'tar',
    '-czf',
    archive,
    '--exclude=node_modules',
    '--exclude=.git',
    '--exclude=data',
    '--exclude=artifacts',
    '--exclude=.env',
    '--exclude=playwright-report',
    '--exclude=test-results',
    '-C',
    root,
    '.',
  ],
  { stdout: 'inherit', stderr: 'inherit' },
)
if ((await tar.exited) !== 0) process.exit(1)
const hash = createHash('sha256').update(readFileSync(archive)).digest('hex')
await Bun.write(`${archive}.sha256`, `${hash}  ${path.basename(archive)}\n`)
console.log(`archive ${archive}`)
console.log(`sha256 ${hash}`)
console.log(`size ${(statSync(archive).size / 1024 / 1024).toFixed(1)} MiB`)
