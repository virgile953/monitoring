import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export interface SshResult {
  code: number
  stdout: string
  stderr: string
  timedOut: boolean
}

export function fingerprintOf(publicKeyBase64: string): string {
  const digest = createHash('sha256')
    .update(Buffer.from(publicKeyBase64, 'base64'))
    .digest('base64')
  return `SHA256:${digest.replace(/=+$/, '')}`
}

export function parseCapabilityOutput(output: string): Record<string, string> {
  const capabilities: Record<string, string> = {}
  for (const line of output.split('\n')) {
    const [key, ...rest] = line.trim().split('=')
    if (key && rest.length) capabilities[key] = rest.join('=').slice(0, 200)
  }
  return capabilities
}

export function redact(value: string): string {
  return value
    .replace(/enr_[A-Za-z0-9_-]+/g, 'enr_[redacted]')
    .replace(/mch_[A-Za-z0-9_-]+/g, 'mch_[redacted]')
    .replace(/-----BEGIN [^-]+-----[\s\S]*?-----END [^-]+-----/g, '[redacted key]')
}

export async function runCommand(
  command: string[],
  timeoutMs: number,
  stdin?: Buffer,
  env?: Record<string, string>,
): Promise<SshResult> {
  let child: ReturnType<typeof Bun.spawn>
  try {
    child = Bun.spawn(command, {
      stdin: stdin ? 'pipe' : 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...Bun.env, LC_ALL: 'C', ...env },
    })
  } catch (error) {
    return { code: -1, stdout: '', stderr: (error as Error).message, timedOut: false }
  }
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    child.kill()
  }, timeoutMs)
  if (stdin && typeof child.stdin !== 'number' && child.stdin) {
    child.stdin.write(stdin)
    child.stdin.end()
  }
  const stdoutStream = child.stdout as ReadableStream<Uint8Array>
  const stderrStream = child.stderr as ReadableStream<Uint8Array>
  const [stdout, stderr] = await Promise.all([
    new Response(stdoutStream).text(),
    new Response(stderrStream).text(),
  ])
  const code = await child.exited
  clearTimeout(timer)
  return { code, stdout: stdout.slice(0, 200_000), stderr: stderr.slice(0, 20_000), timedOut }
}

export async function runSsh(
  options: {
    host: string
    port: number
    username: string
    keyPath: string
    knownHostsPath: string
    fingerprint: string
  },
  command: string,
  stdin?: Buffer,
  timeoutMs = 45_000,
): Promise<SshResult> {
  if (!options.fingerprint) {
    return { code: -1, stdout: '', stderr: 'missing host key fingerprint', timedOut: false }
  }
  // The known-hosts file is materialised from the approved key by the worker's scan step.
  const knownHostsExists = existsSync(options.knownHostsPath)
  if (!knownHostsExists) {
    const scan = await runCommand(
      ['ssh-keyscan', '-T', '8', '-p', String(options.port), options.host],
      15_000,
    )
    if (scan.code !== 0) {
      return { code: -1, stdout: '', stderr: 'host key scan failed', timedOut: false }
    }
    const lines: string[] = []
    for (const line of scan.stdout.split('\n')) {
      const parts = line.trim().split(/\s+/)
      if (parts.length < 3) continue
      const key = parts[2] as string
      if (fingerprintOf(key) !== options.fingerprint) continue
      const marker = options.port === 22 ? options.host : `[${options.host}]:${options.port}`
      lines.push(`${marker} ${parts[1]} ${key}`)
    }
    if (lines.length === 0) {
      return {
        code: -1,
        stdout: '',
        stderr: 'host key no longer matches approved fingerprint',
        timedOut: false,
      }
    }
    mkdirSync(path.dirname(options.knownHostsPath), { recursive: true, mode: 0o700 })
    writeFileSync(options.knownHostsPath, `${lines.join('\n')}\n`, { mode: 0o600 })
  }
  const args = [
    '-o',
    'BatchMode=yes',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    `UserKnownHostsFile=${options.knownHostsPath}`,
    '-o',
    'GlobalKnownHostsFile=/dev/null',
    '-o',
    'IdentitiesOnly=yes',
    '-o',
    'ConnectTimeout=10',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=2',
    '-i',
    options.keyPath,
    '-p',
    String(options.port),
    `${options.username}@${options.host}`,
    '--',
    command,
  ]
  return runCommand(['ssh', ...args], timeoutMs, stdin)
}
