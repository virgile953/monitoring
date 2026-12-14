import type { AppDatabase } from '@monitoring/database'
import type { AppConfig } from '../../../config.ts'
import type { Logger } from '../../../logger.ts'
import type { EnrollmentService } from '../../enrollment.ts'
import type { ProvisioningService } from '../../provisioning.ts'
import type { ProvisioningJobStore } from './job-store.ts'
import type { SshRunner } from './ssh-runner.ts'

export type SshFactory = (
  config: AppConfig,
  job: { id: string; hostKeyFingerprint: string | null },
  target: { host: string; port: number; username: string; credentialRef: string },
) => SshRunner

export type ProvisioningWorkerContext = {
  db: AppDatabase
  config: AppConfig
  enrollment: EnrollmentService
  service: ProvisioningService
  store: ProvisioningJobStore
  logger: Logger
  ssh: SshFactory
}
