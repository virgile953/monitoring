import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Page, test } from '@playwright/test'

const workDir = '/tmp/opencode/phase80-real-agent'
const screenshotDir = '/tmp/opencode/phase80-screenshots'

async function waitFor<T>(label: string, timeoutMs: number, probe: () => Promise<T | null>) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await probe()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function overviewMachine(page: Page, machineId: string) {
  const response = await page.request.get('/api/v1/agent-configuration/overview')
  if (!response.ok()) return null
  const body = (await response.json()) as {
    machines: Array<{
      machineId: string
      machineStatus: string
      supportsManagement: boolean
      ownership: string
      desiredRevision: number
      appliedRevision: number | null
      deliveryStatus: string
    }>
  }
  return body.machines.find((row) => row.machineId === machineId) ?? null
}

async function machineConfiguration(page: Page, machineId: string) {
  const response = await page.request.get(`/api/v1/machines/${machineId}/configuration`)
  if (!response.ok()) return null
  return (await response.json()) as {
    machineId: string
    ownership: string
    desiredRevision: number
    appliedRevision: number | null
    appliedDigest: string | null
    deliveryStatus: string
  }
}

test('real compiled Go agent applies, preserves and re-applies configuration across restart and replacement', async ({
  page,
}) => {
  rmSync(workDir, { recursive: true, force: true })
  mkdirSync(workDir, { recursive: true })
  const binary = join(workDir, 'monitoring-agent')
  const agentDir = join(process.cwd(), 'apps/agent')
  const build = spawnSync('go', ['build', '-trimpath', '-o', binary, './cmd/monitoring-agent'], {
    cwd: agentDir,
    env: { ...process.env, CGO_ENABLED: '0' },
    encoding: 'utf8',
  })
  if (build.status !== 0) throw new Error(`go build failed: ${build.stderr}`)
  const version = spawnSync(binary, ['--version'], { encoding: 'utf8' })
  expect(version.status).toBe(0)
  expect(version.stdout).toContain('monitoring-agent-go')

  const tokenResponse = await page.request.post('/api/v1/enrollment-tokens', {
    data: { label: 'Real E2E agent', ttlSeconds: 3600, autoApprove: true },
  })
  expect(tokenResponse.ok()).toBeTruthy()
  const { token } = (await tokenResponse.json()) as { token: string }

  const agentDataDir = join(workDir, 'agent-data')
  mkdirSync(agentDataDir, { recursive: true })
  const agentConfigPath = join(workDir, 'agent.json')
  writeFileSync(
    agentConfigPath,
    JSON.stringify(
      {
        serverUrl: 'ws://127.0.0.1:4174',
        enrollmentToken: token,
        dataDir: agentDataDir,
        intervals: { cpu: 2000, memory: 2000, network: 2000, heartbeat: 2000 },
        enabledCollectors: ['cpu', 'memory', 'network'],
        monitoredServices: [],
        accountingInterfaces: [],
        dockerEnabled: false,
        updatesEnabled: false,
        allowInsecureTls: false,
        bufferLimit: 720,
        logLevel: 'error',
      },
      null,
      2,
    ),
  )
  const cachePath = join(agentDataDir, 'monitoring-config-cache.json')
  const agentLog: string[] = []
  let child: ReturnType<typeof spawn> | null = null
  let profileId: string | null = null
  let machineId: string | null = null
  const start = (executable: string) => {
    child = spawn(executable, ['--config', agentConfigPath], { cwd: workDir })
    child.stdout?.on('data', (chunk) => agentLog.push(String(chunk)))
    child.stderr?.on('data', (chunk) => agentLog.push(String(chunk)))
  }
  const stop = async () => {
    if (!child || child.exitCode !== null) return
    const exiting = new Promise<void>((resolve) => child!.once('exit', () => resolve()))
    child.kill('SIGTERM')
    await Promise.race([exiting, new Promise((resolve) => setTimeout(resolve, 5_000))])
    if (child.exitCode === null) child.kill('SIGKILL')
  }

  try {
    start(binary)
    const enrolled = await waitFor('agent enrollment', 30_000, async () => {
      if (child?.exitCode !== null) throw new Error(`agent exited: ${agentLog.join('')}`)
      try {
        const config = JSON.parse(readFileSync(agentConfigPath, 'utf8')) as {
          machineId?: string
          credential?: string
        }
        return config.machineId && config.credential ? config : null
      } catch {
        return null
      }
    })
    machineId = enrolled.machineId as string
    const originalLocalConfig = readFileSync(agentConfigPath, 'utf8')

    const profileResponse = await page.request.post('/api/v1/agent-configuration/profiles', {
      data: {
        name: 'E2E Real agent profile',
        description: 'Applied to a locally compiled Go agent',
        settings: { intervals: { cpu: 12000 } },
      },
    })
    expect(profileResponse.ok()).toBeTruthy()
    const profile = (await profileResponse.json()) as { id: string }
    profileId = profile.id

    const withCapability = await waitFor('agent capability', 20_000, async () => {
      const row = await overviewMachine(page, machineId)
      return row?.machineStatus === 'online' && row.supportsManagement ? row : null
    })
    expect(withCapability.deliveryStatus).toBe('local')

    await page.goto(`/machines/${machineId}`)
    await page.getByRole('tab', { name: 'Configuration' }).click()
    await expect(page.getByText('Ownership and delivery').first()).toBeVisible()
    await expect(page.getByText('Locally configured').first()).toBeVisible()
    await page.getByRole('button', { name: 'Centralize machine…' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText('Review configuration change')).toBeVisible()
    await dialog.getByRole('button', { name: 'Confirm and apply' }).click()
    await expect(dialog).toBeHidden()

    const firstApply = await waitFor('real agent managed config ack', 20_000, async () => {
      const row = await machineConfiguration(page, machineId)
      return row?.deliveryStatus === 'synchronized' && row.appliedRevision !== null ? row : null
    })
    expect(firstApply.ownership).toBe('managed')
    expect(firstApply.appliedRevision).toBeGreaterThanOrEqual(1)
    expect(firstApply.appliedDigest).toBeTruthy()
    expect(existsSync(cachePath)).toBeTruthy()
    const cache = JSON.parse(readFileSync(cachePath, 'utf8')) as {
      machineId: string
      mode: string
      revision: number
      generation: string
      digest: string
    }
    expect(cache.machineId).toBe(machineId)
    expect(cache.mode).toBe('managed')
    expect(cache.revision).toBe(firstApply.appliedRevision)
    expect(cache.generation).toBeTruthy()
    expect(cache.digest).toBe(firstApply.appliedDigest)
    expect(readFileSync(agentConfigPath, 'utf8')).toBe(originalLocalConfig)

    const overridesCard = page
      .locator('[data-slot="card"]')
      .filter({ hasText: 'Profile and machine overrides' })
    await overridesCard.getByRole('combobox').click()
    await page.getByRole('option', { name: 'E2E Real agent profile' }).click()
    await expect(dialog.getByText('Review configuration change')).toBeVisible()
    await dialog.getByRole('button', { name: 'Confirm and apply' }).click()
    await expect(dialog).toBeHidden()
    const profiledApply = await waitFor('real agent profile revision ack', 20_000, async () => {
      const row = await machineConfiguration(page, machineId)
      return row?.deliveryStatus === 'synchronized' &&
        row.appliedRevision !== null &&
        row.appliedRevision > firstApply.appliedRevision!
        ? row
        : null
    })
    expect(profiledApply.appliedDigest).not.toBe(firstApply.appliedDigest)
    expect(readFileSync(agentConfigPath, 'utf8')).toBe(originalLocalConfig)
    mkdirSync(screenshotDir, { recursive: true })
    await page.screenshot({
      path: `${screenshotDir}/real-agent-synchronized-1280x720.png`,
      fullPage: true,
    })

    // Restart, then replace the executable with a fresh copy, preserving the
    // identity, local config and acknowledged managed revision.
    await stop()
    start(binary)
    await waitFor('agent restart reconnect', 20_000, async () => {
      const row = await overviewMachine(page, machineId)
      return row?.machineStatus === 'online' && row.deliveryStatus === 'synchronized' ? row : null
    })
    await stop()
    const replacement = join(workDir, 'monitoring-agent-replacement')
    copyFileSync(binary, replacement)
    start(replacement)
    const afterReplacement = await waitFor('replacement agent reconnect', 20_000, async () => {
      const [row, config] = await Promise.all([
        overviewMachine(page, machineId),
        machineConfiguration(page, machineId),
      ])
      return row?.machineStatus === 'online' &&
        config?.deliveryStatus === 'synchronized' &&
        config.appliedDigest
        ? config
        : null
    })
    expect(afterReplacement.appliedRevision).toBe(profiledApply.appliedRevision)
    expect(afterReplacement.appliedDigest).toBe(profiledApply.appliedDigest)
    expect(JSON.parse(readFileSync(cachePath, 'utf8')).revision).toBe(profiledApply.appliedRevision)
    expect(readFileSync(agentConfigPath, 'utf8')).toBe(originalLocalConfig)
    const overview = await page.request.get('/api/v1/agent-configuration/overview')
    const machines = ((await overview.json()) as { machines: Array<{ machineId: string }> })
      .machines
    expect(machines.filter((row) => row.machineId === machineId)).toHaveLength(1)
  } finally {
    await stop()
    if (profileId) {
      await page.request
        .delete(`/api/v1/agent-configuration/profiles/${profileId}`, {
          data: { strategy: 'global' },
        })
        .catch(() => null)
    }
    if (machineId) {
      const cleanup = spawnSync(
        'bun',
        [
          '-e',
          `import { Database } from 'bun:sqlite';
const db = new Database(process.env.DB_PATH);
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA busy_timeout = 5000');
db.query('DELETE FROM machines WHERE id = ?').run(process.env.MACHINE_ID);
db.close();`,
        ],
        {
          env: {
            ...process.env,
            DB_PATH: '/tmp/monitoring-playwright/monitoring.sqlite',
            MACHINE_ID: machineId,
          },
          encoding: 'utf8',
        },
      )
      if (cleanup.status !== 0) {
        console.error(`real agent machine cleanup failed: ${cleanup.stderr}`)
      }
    }
    rmSync(workDir, { recursive: true, force: true })
  }
})
