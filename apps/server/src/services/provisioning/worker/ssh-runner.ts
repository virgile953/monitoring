import path from 'node:path'
import type { AppConfig } from '../../../config.ts'
import { runSsh, type SshResult } from '../../../modules/provisioning/ssh.ts'

export type SshRunner = {
  run: (command: string, stdin?: Buffer, timeoutMs?: number) => Promise<SshResult>
}

export function createSshRunner(
  config: AppConfig,
  job: { id: string; hostKeyFingerprint: string | null },
  target: {
    host: string
    port: number
    username: string
    credentialRef: string
  },
): SshRunner {
  const keyPath = path.join(config.provisioningKeyDir, target.credentialRef)
  const knownHostsPath = path.join(config.provisioningKnownHostsDir, `${job.id}.known_hosts`)
  return {
    run: (command, stdin, timeoutMs = 45_000) =>
      runSsh(
        {
          host: target.host,
          port: target.port,
          username: target.username,
          keyPath,
          knownHostsPath,
          fingerprint: job.hostKeyFingerprint ?? '',
        },
        command,
        stdin,
        timeoutMs,
      ),
  }
}
