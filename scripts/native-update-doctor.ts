#!/usr/bin/env bun
import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const root = process.env.RACKONTE_ROOT ?? '/opt/rackonte'
const stateDir = process.env.UPDATER_STATE_DIR ?? '/var/lib/rackonte-updater'
const socket = process.env.UPDATER_SOCKET ?? '/run/rackonte-updater/control.sock'
const inbox = process.env.UPDATER_INBOX ?? '/etc/rackonte/updater'
const database = process.env.DATABASE_PATH ?? '/var/lib/rackonte/monitoring.sqlite'
const results: Array<{ status: 'ok' | 'warn' | 'fail' | 'info'; name: string; detail: string }> = []
const add = (status: 'ok' | 'warn' | 'fail' | 'info', name: string, detail: string) =>
  results.push({ status, name, detail })

function can(path: string, mode: number): boolean {
  try {
    accessSync(path, mode)
    return true
  } catch {
    return false
  }
}

add('info', 'root', root)
add(
  'info',
  'layout',
  `${root}/current -> ${existsSync(join(root, 'current')) ? 'present' : 'missing'}`,
)
const current = join(root, 'current')
add(
  existsSync(current) ? 'ok' : 'fail',
  'current-release',
  existsSync(current)
    ? 'Current release symlink/directory exists'
    : 'Expected /opt/rackonte/current installation layout',
)
const releaseJson = join(current, 'RELEASE.json')
if (existsSync(releaseJson)) {
  try {
    const metadata = JSON.parse(readFileSync(releaseJson, 'utf8')) as Record<string, unknown>
    add(
      metadata.official === true ? 'ok' : 'warn',
      'release-metadata',
      `component=${metadata.component ?? 'unknown'} version=${metadata.version ?? 'unknown'} official=${String(metadata.official)} distribution=${metadata.distribution ?? 'unknown'}`,
    )
  } catch {
    add('fail', 'release-metadata', 'RELEASE.json is not valid JSON')
  }
} else {
  add('warn', 'release-metadata', 'No RELEASE.json found in current release')
}
for (const [name, path, mode] of [
  ['root-writable-by-updater', root, constants.W_OK],
  ['state-dir', stateDir, constants.R_OK | constants.W_OK],
  ['inbox-readable', inbox, constants.R_OK],
  ['database-readable', database, constants.R_OK],
  ['database-parent-writable', join(database, '..'), constants.W_OK],
] as const) {
  if (!existsSync(path)) {
    add(name.includes('writable') ? 'warn' : 'fail', name, `Path does not exist: ${path}`)
    continue
  }
  add(
    can(path, mode) ? 'ok' : 'warn',
    name,
    can(path, mode)
      ? `Accessible: ${path}`
      : `Insufficient access for current user (run diagnostics as rackonte/rackonte-updater): ${path}`,
  )
}
for (const suffix of ['-wal', '-shm']) {
  const file = `${database}${suffix}`
  if (existsSync(file)) {
    const stats = statSync(file)
    add('ok', `sqlite${suffix}`, `Present (${stats.size} bytes); preserve during backup/upgrade`)
  } else {
    add('info', `sqlite${suffix}`, 'Not present (no active WAL writer at check time)')
  }
}
const policyFiles = [
  join(inbox, 'policy.json'),
  join(inbox, 'approval.json'),
  join(inbox, 'public.pem'),
]
for (const file of policyFiles) {
  if (!existsSync(file)) {
    add('info', 'operator-config', `Absent: ${file}`)
    continue
  }
  if (file.endsWith('policy.json')) {
    try {
      const policy = JSON.parse(readFileSync(file, 'utf8')) as {
        mode?: string
        allowedChannels?: string[]
        catalogUrl?: string
      }
      add(
        policy.mode === 'dashboard-approved' ? 'ok' : 'info',
        'update-policy',
        `mode=${policy.mode ?? 'unknown'} allowedChannels=${(policy.allowedChannels ?? []).join(',') || 'stable'} catalog=${policy.catalogUrl ? 'configured' : 'file/upstream'}`,
      )
    } catch {
      add('fail', 'update-policy', 'policy.json is not valid JSON')
    }
  } else {
    add('ok', 'operator-config', `Present: ${file}`)
  }
}
if (existsSync(socket)) {
  const stats = statSync(socket)
  add(
    (stats.mode & 0o007) === 0 ? 'ok' : 'warn',
    'coordinator-socket',
    `Present with mode ${(stats.mode & 0o777).toString(8)} (group access only expected)`,
  )
} else {
  add(
    'warn',
    'coordinator-socket',
    `Coordinator socket not present at ${socket}; coordinator may be stopped`,
  )
}
for (const unit of ['rackonte.service', 'rackonte-updater.service']) {
  const path = `/etc/systemd/system/${unit}`
  add(
    existsSync(path) ? 'ok' : 'warn',
    'systemd-unit',
    existsSync(path) ? `Installed: ${path}` : `Missing: ${path}`,
  )
}
add(
  existsSync('/etc/polkit-1/rules.d') ? 'ok' : 'warn',
  'polkit',
  existsSync('/etc/polkit-1/rules.d')
    ? 'Polkit rules directory present; verify rackonte-updater rule is installed'
    : 'Polkit rules directory not found',
)
add(
  'info',
  'demomode',
  process.env.DEMO_MODE === 'true'
    ? 'DEMO_MODE=true: coordinator and update operations remain disabled'
    : 'Demo mode not enabled',
)
for (const entry of results) console.log(`${entry.status.padEnd(4)} ${entry.name}: ${entry.detail}`)
console.log('\nRead-only diagnostic completed. No files, services or databases were modified.')
if (results.some((entry) => entry.status === 'fail')) process.exitCode = 1
