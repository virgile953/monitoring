export type Step = {
  key: string
  label: string
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped'
  detail: string | null
  at: number | null
}

export const JOB_STEPS = [
  ['connect', 'Test SSH connectivity'],
  ['host-key', 'Verify SSH host key'],
  ['detect', 'Detect distribution and architecture'],
  ['systemd', 'Check systemd availability'],
  ['privileges', 'Verify installation privileges'],
  ['artifact', 'Verify agent artifact'],
  ['identity', 'Create monitoring system user'],
  ['install', 'Install agent executable'],
  ['configure', 'Write protected configuration'],
  ['service', 'Install and start systemd service'],
  ['enroll', 'Wait for authenticated enrollment'],
  ['telemetry', 'Verify first telemetry snapshot'],
] as const

export function initialSteps(): Step[] {
  return JOB_STEPS.map(([key, label]) => ({
    key,
    label,
    status: 'pending' as const,
    detail: null,
    at: null,
  }))
}
