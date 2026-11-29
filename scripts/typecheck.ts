#!/usr/bin/env bun
const projects = [
  'packages/shared',
  'packages/protocol',
  'packages/database',
  'packages/collectors',
  'packages/provisioning',
  'apps/server',
  'apps/agent',
  'apps/web',
]
let failed = false
for (const project of projects) {
  process.stdout.write(`typecheck ${project} ... `)
  const child = Bun.spawn(['bunx', 'tsc', '-p', `${project}/tsconfig.json`, '--noEmit'], {
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  if (code === 0) {
    console.log('ok')
  } else {
    failed = true
    console.log('FAILED')
    process.stdout.write(stdout)
    process.stderr.write(stderr)
  }
}
process.exit(failed ? 1 : 0)
