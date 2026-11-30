import { z } from 'zod'

export const ACTION_RISKS = ['informational', 'low', 'disruptive', 'high'] as const
export type ActionRisk = (typeof ACTION_RISKS)[number]

export const ACTION_GROUPS = [
  'agent',
  'system',
  'package',
  'service',
  'container',
  'backup',
  'wol',
] as const
export type ActionGroup = (typeof ACTION_GROUPS)[number]

export type ActionExecutor = 'agent' | 'ssh'

export interface ActionPlanStep {
  key: string
  label: string
  command: string
  timeoutMs: number
}

export interface ActionContext {
  /** Explicitly allowlisted systemd unit or container id resolved by the server. */
  target: string
  /** Root-owned unit/script reference from the machine's backup allowlist. */
  backupUnit?: string
}

export interface ActionDefinition {
  id: string
  name: string
  description: string
  group: ActionGroup
  risk: ActionRisk
  executor: ActionExecutor
  /** Agent command kind for executor=agent. */
  command?: string
  requiredCapabilities: string[]
  supportedOs: string[]
  confirmation: 'none' | 'confirm' | 'typed'
  timeoutMs: number
  concurrency: 'exclusive'
  idempotent: boolean
  parameters: z.ZodType<Record<string, unknown>>
  buildSteps?: (params: Record<string, unknown>, context: ActionContext) => ActionPlanStep[]
}

const unitName = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9_.@:-]+\.(service|timer|socket|path|mount|target)$/, 'invalid unit name')
const containerId = z.string().regex(/^[a-f0-9]{12,64}$/, 'invalid container id')
const noParams = z.object({}).strict()

function fixed(command: string, timeoutMs = 60_000): ActionPlanStep[] {
  return [
    {
      key: 'execute',
      label: 'Execute fixed command',
      command,
      timeoutMs,
    },
  ]
}

export const ACTIONS: ActionDefinition[] = [
  {
    id: 'agent.update',
    name: 'Update agent',
    description: 'Install a signed compatible agent release and verify reconnection.',
    group: 'agent',
    risk: 'disruptive',
    executor: 'ssh',
    requiredCapabilities: ['systemd', 'ssh'],
    supportedOs: ['ubuntu', 'debian'],
    confirmation: 'confirm',
    timeoutMs: 300_000,
    concurrency: 'exclusive',
    idempotent: false,
    parameters: z.object({ releaseId: z.string().uuid(), force: z.boolean().optional() }).strict(),
  },
  {
    id: 'agent.reinstall',
    name: 'Reinstall agent',
    description: 'Reinstall the installed release, preserving identity and configuration.',
    group: 'agent',
    risk: 'disruptive',
    executor: 'ssh',
    requiredCapabilities: ['systemd', 'ssh'],
    supportedOs: ['ubuntu', 'debian'],
    confirmation: 'confirm',
    timeoutMs: 300_000,
    concurrency: 'exclusive',
    idempotent: false,
    parameters: noParams,
  },
  {
    id: 'agent.rollback',
    name: 'Roll back agent',
    description: 'Restore the retained previous agent binary and verify reconnection.',
    group: 'agent',
    risk: 'disruptive',
    executor: 'ssh',
    requiredCapabilities: ['systemd', 'ssh'],
    supportedOs: ['ubuntu', 'debian'],
    confirmation: 'confirm',
    timeoutMs: 300_000,
    concurrency: 'exclusive',
    idempotent: false,
    parameters: noParams,
  },
  {
    id: 'agent.restart',
    name: 'Restart agent',
    description: 'Restart monitoring-agent.service and verify a new authenticated session.',
    group: 'agent',
    risk: 'disruptive',
    executor: 'ssh',
    requiredCapabilities: ['systemd', 'ssh'],
    supportedOs: ['ubuntu', 'debian'],
    confirmation: 'confirm',
    timeoutMs: 120_000,
    concurrency: 'exclusive',
    idempotent: false,
    parameters: noParams,
    buildSteps: () =>
      fixed(
        'sudo -n systemctl restart monitoring-agent.service && sudo -n systemctl is-active monitoring-agent.service',
        60_000,
      ),
  },
  ...(
    [
      ['refresh_inventory', 'Refresh hardware inventory'],
      ['refresh_collectors', 'Refresh collector status'],
      ['refresh_services', 'Refresh service inventory'],
      ['refresh_containers', 'Refresh container inventory'],
      ['refresh_updates', 'Refresh update status'],
      ['latency_refresh', 'Run latency probes now'],
    ] as const
  ).map(
    ([kind, name]): ActionDefinition => ({
      id: `agent.${kind}`,
      name,
      description: `${name} through the authenticated agent connection.`,
      group: 'agent',
      risk: 'informational',
      executor: 'agent',
      command: kind,
      requiredCapabilities: ['agent'],
      supportedOs: ['ubuntu', 'debian'],
      confirmation: 'none',
      timeoutMs: 60_000,
      concurrency: 'exclusive',
      idempotent: true,
      parameters: noParams,
    }),
  ),
  {
    id: 'management.test',
    name: 'Test SSH connection',
    description:
      'Verify host key, authentication, operating system, systemd, sudo and installed capabilities.',
    group: 'system',
    risk: 'informational',
    executor: 'ssh',
    requiredCapabilities: ['ssh'],
    supportedOs: ['ubuntu', 'debian'],
    confirmation: 'none',
    timeoutMs: 60_000,
    concurrency: 'exclusive',
    idempotent: true,
    parameters: noParams,
    buildSteps: () =>
      fixed(
        "printf 'hostname='; hostname; printf 'arch='; uname -m; printf 'os='; . /etc/os-release && printf '%s\\n' \"$ID\"; printf 'version='; . /etc/os-release && printf '%s\\n' \"$VERSION_ID\"; printf 'systemd='; systemctl --version | head -1; printf 'sudo='; if sudo -n true 2>/dev/null; then echo available; else echo unavailable; fi; printf 'agent='; if test -x /usr/local/bin/monitoring-agent; then /usr/local/bin/monitoring-agent --version 2>/dev/null || echo installed; else echo absent; fi; printf 'docker='; if command -v docker >/dev/null; then echo available; else echo absent; fi; printf 'apt='; if command -v apt-get >/dev/null; then echo available; else echo absent; fi; printf 'tailscale='; if command -v tailscale >/dev/null; then tailscale ip -4 2>/dev/null | head -1 || echo installed; else echo absent; fi",
        45_000,
      ),
  },
  {
    id: 'management.test_sudo',
    name: 'Test passwordless sudo',
    description: 'Verify that the configured account can run sudo without a password.',
    group: 'system',
    risk: 'informational',
    executor: 'ssh',
    requiredCapabilities: ['sudo'],
    supportedOs: ['ubuntu', 'debian'],
    confirmation: 'none',
    timeoutMs: 30_000,
    concurrency: 'exclusive',
    idempotent: true,
    parameters: noParams,
    buildSteps: () => fixed('sudo -n true && echo sudo-available', 20_000),
  },
  {
    id: 'management.refresh_capabilities',
    name: 'Refresh management capabilities',
    description:
      'Re-run the read-only SSH capability probe and update persisted machine capabilities.',
    group: 'system',
    risk: 'informational',
    executor: 'ssh',
    requiredCapabilities: ['ssh'],
    supportedOs: ['ubuntu', 'debian'],
    confirmation: 'none',
    timeoutMs: 60_000,
    concurrency: 'exclusive',
    idempotent: true,
    parameters: noParams,
    buildSteps: () =>
      fixed(
        "printf 'hostname='; hostname; printf 'arch='; uname -m; printf 'os='; . /etc/os-release && printf '%s\\n' \"$ID\"; printf 'version='; . /etc/os-release && printf '%s\\n' \"$VERSION_ID\"; printf 'systemd='; systemctl --version | head -1; printf 'sudo='; if sudo -n true 2>/dev/null; then echo available; else echo unavailable; fi; printf 'agent='; if test -x /usr/local/bin/monitoring-agent; then echo installed; else echo absent; fi; printf 'docker='; if command -v docker >/dev/null; then echo available; else echo absent; fi; printf 'apt='; if command -v apt-get >/dev/null; then echo available; else echo absent; fi",
        45_000,
      ),
  },
  {
    id: 'system.refresh_packages',
    name: 'Refresh package indexes',
    description: 'Run apt-get update without upgrading packages.',
    group: 'package',
    risk: 'low',
    executor: 'ssh',
    requiredCapabilities: ['apt', 'sudo'],
    supportedOs: ['ubuntu', 'debian'],
    confirmation: 'confirm',
    timeoutMs: 300_000,
    concurrency: 'exclusive',
    idempotent: true,
    parameters: noParams,
    buildSteps: () => fixed('sudo -n apt-get update', 240_000),
  },
  {
    id: 'system.package_plan',
    name: 'Preview package changes',
    description: 'Show the simulated apt upgrade plan, including removals.',
    group: 'package',
    risk: 'informational',
    executor: 'ssh',
    requiredCapabilities: ['apt', 'sudo'],
    supportedOs: ['ubuntu', 'debian'],
    confirmation: 'none',
    timeoutMs: 180_000,
    concurrency: 'exclusive',
    idempotent: true,
    parameters: noParams,
    buildSteps: () => fixed('sudo -n apt-get -s upgrade', 120_000),
  },
  {
    id: 'system.apply_security_updates',
    name: 'Apply security updates',
    description: 'Install security updates only. Does not reboot automatically.',
    group: 'package',
    risk: 'high',
    executor: 'ssh',
    requiredCapabilities: ['apt', 'sudo'],
    supportedOs: ['ubuntu', 'debian'],
    confirmation: 'typed',
    timeoutMs: 1_800_000,
    concurrency: 'exclusive',
    idempotent: false,
    parameters: noParams,
    buildSteps: () =>
      fixed(
        "sudo -n apt-get -y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold install --only-upgrade $(apt-get -s upgrade | awk '/^Inst / && /security/ {print $2}')",
        1_500_000,
      ),
  },
  {
    id: 'system.apply_updates',
    name: 'Apply package updates',
    description: 'Install all available upgrades after rejecting plans that remove packages.',
    group: 'package',
    risk: 'high',
    executor: 'ssh',
    requiredCapabilities: ['apt', 'sudo'],
    supportedOs: ['ubuntu', 'debian'],
    confirmation: 'typed',
    timeoutMs: 1_800_000,
    concurrency: 'exclusive',
    idempotent: false,
    parameters: noParams,
    buildSteps: () =>
      fixed(
        'sudo -n apt-get -y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold upgrade',
        1_500_000,
      ),
  },
  {
    id: 'system.reboot',
    name: 'Reboot machine',
    description:
      'Request a reboot and verify a changed boot ID and new agent session when possible.',
    group: 'system',
    risk: 'high',
    executor: 'ssh',
    requiredCapabilities: ['sudo', 'systemd'],
    supportedOs: ['ubuntu', 'debian'],
    confirmation: 'typed',
    timeoutMs: 300_000,
    concurrency: 'exclusive',
    idempotent: false,
    parameters: noParams,
    buildSteps: () => fixed('sudo -n systemctl reboot --no-block', 15_000),
  },
  {
    id: 'system.shutdown',
    name: 'Shut down machine',
    description:
      'Request shutdown and observe loss of connectivity; power state cannot be confirmed remotely.',
    group: 'system',
    risk: 'high',
    executor: 'ssh',
    requiredCapabilities: ['sudo', 'systemd'],
    supportedOs: ['ubuntu', 'debian'],
    confirmation: 'typed',
    timeoutMs: 120_000,
    concurrency: 'exclusive',
    idempotent: false,
    parameters: noParams,
    buildSteps: () => fixed('sudo -n systemctl poweroff --no-block', 15_000),
  },
  {
    id: 'system.reboot_required',
    name: 'Check reboot requirement',
    description: 'Read /var/run/reboot-required without changing the machine.',
    group: 'system',
    risk: 'informational',
    executor: 'ssh',
    requiredCapabilities: ['sudo'],
    supportedOs: ['ubuntu', 'debian'],
    confirmation: 'none',
    timeoutMs: 30_000,
    concurrency: 'exclusive',
    idempotent: true,
    parameters: noParams,
    buildSteps: () =>
      fixed(
        'if test -f /var/run/reboot-required; then echo required; else echo not-required; fi',
        15_000,
      ),
  },
  ...(
    [
      ['start', 'Start service'],
      ['stop', 'Stop service'],
      ['restart', 'Restart service'],
      ['reload', 'Reload service'],
    ] as const
  ).map(
    ([verb, name]): ActionDefinition => ({
      id: `service.${verb}`,
      name,
      description: `${name} after checking the machine-specific allowlist.`,
      group: 'service',
      risk: verb === 'stop' ? 'high' : 'disruptive',
      executor: 'ssh',
      requiredCapabilities: ['systemd', 'sudo'],
      supportedOs: ['ubuntu', 'debian'],
      confirmation: verb === 'stop' ? 'typed' : 'confirm',
      timeoutMs: 120_000,
      concurrency: 'exclusive',
      idempotent: verb !== 'restart',
      parameters: z.object({ name: unitName }).strict(),
      buildSteps: (_, context) =>
        fixed(
          `sudo -n systemctl ${verb} -- ${context.target} && sudo -n systemctl is-active -- ${context.target}`,
          90_000,
        ),
    }),
  ),
  ...(
    [
      ['start', 'Start container'],
      ['stop', 'Stop container'],
      ['restart', 'Restart container'],
    ] as const
  ).map(
    ([verb, name]): ActionDefinition => ({
      id: `container.${verb}`,
      name,
      description: `${name} by immutable container id after allowlist validation.`,
      group: 'container',
      risk: verb === 'stop' ? 'high' : 'disruptive',
      executor: 'ssh',
      requiredCapabilities: ['docker', 'sudo'],
      supportedOs: ['ubuntu', 'debian'],
      confirmation: verb === 'stop' ? 'typed' : 'confirm',
      timeoutMs: 120_000,
      concurrency: 'exclusive',
      idempotent: verb !== 'restart',
      parameters: z.object({ containerId }).strict(),
      buildSteps: (_params, context) =>
        fixed(
          `sudo -n docker ${verb} -- ${context.target} && sudo -n docker inspect -f '{{.State.Status}}' -- ${context.target}`,
          90_000,
        ),
    }),
  ),
  {
    id: 'backup.run',
    name: 'Run configured backup',
    description:
      'Start a root-owned, pre-approved backup unit or script and report execution separately from restore verification.',
    group: 'backup',
    risk: 'low',
    executor: 'ssh',
    requiredCapabilities: ['backup', 'sudo'],
    supportedOs: ['ubuntu', 'debian'],
    confirmation: 'confirm',
    timeoutMs: 3_600_000,
    concurrency: 'exclusive',
    idempotent: false,
    parameters: z.object({ backupId: z.string().uuid() }).strict(),
    buildSteps: (_params, context) => {
      if (!context.backupUnit) throw new Error('Backup unit is required')
      return fixed(
        `sudo -n systemctl start -- ${context.backupUnit} && sudo -n systemctl show -p ActiveState -p Result -- ${context.backupUnit}`,
        1_500_000,
      )
    },
  },
  {
    id: 'wol.wake',
    name: 'Wake machine',
    description:
      'Send a Wake-on-LAN magic packet through an authorized relay and wait for the agent.',
    group: 'wol',
    risk: 'low',
    executor: 'ssh',
    requiredCapabilities: ['wol', 'ssh'],
    supportedOs: ['ubuntu', 'debian'],
    confirmation: 'confirm',
    timeoutMs: 300_000,
    concurrency: 'exclusive',
    idempotent: true,
    parameters: noParams,
  },
]

export const ACTION_MAP = new Map(ACTIONS.map((action) => [action.id, action]))

export function getAction(id: string): ActionDefinition {
  const action = ACTION_MAP.get(id)
  if (!action) throw new Error(`Unsupported action: ${id}`)
  return action
}

export function parseActionParams(
  action: ActionDefinition,
  value: unknown,
): Record<string, unknown> {
  const result = action.parameters.safeParse(value ?? {})
  if (!result.success) {
    throw new Error(result.error.issues.map((issue) => issue.message).join('; '))
  }
  return result.data as Record<string, unknown>
}

export const AGENT_COMMAND_ACTIONS = new Set(
  ACTIONS.filter((action) => action.executor === 'agent').map((action) => action.id),
)
