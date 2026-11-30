import { describe, expect, test } from 'bun:test'
import { installScript } from '../apps/server/src/app.ts'

describe('agent installer', () => {
  const script = installScript(
    'https://monitoring.example.com',
    'wss://agents.example.com',
    'enr_example',
  )

  test('points the agent at the split agent ingress hostname', () => {
    expect(script).toContain('"serverUrl": "wss://agents.example.com"')
    expect(script).toContain("BASE='https://monitoring.example.com'")
  })

  test('lets the unprivileged agent persist its credential after enrollment', () => {
    expect(script).toContain('ReadWritePaths=/var/lib/monitoring-agent /etc/monitoring-agent')
    expect(script).toContain('RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK')
    expect(script).toContain(
      'install -d -o monitoring-agent -g monitoring-agent -m 0700 /etc/monitoring-agent',
    )
    expect(script).toContain(
      'chown monitoring-agent:monitoring-agent /etc/monitoring-agent/agent.json',
    )
    expect(script).toContain('chmod 0600 /etc/monitoring-agent/agent.json')
  })

  test('quotes the enrollment token and rejects unsupported architectures', () => {
    expect(script).toContain("TOKEN='enr_example'")
    expect(script).toContain('Unsupported architecture')
  })
})
