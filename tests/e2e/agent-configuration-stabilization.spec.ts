import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import { openDashboard } from './helpers'

const screenshotDir = '/tmp/opencode/phase80-screenshots'
const DATABASE_PATH = '/tmp/monitoring-playwright/monitoring.sqlite'

test.describe.configure({ mode: 'serial' })

async function login(browser: import('@playwright/test').Browser, baseURL: string, email: string) {
  const context = await browser.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
  })
  const page = await context.newPage()
  await page.goto('/login')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill('correct-horse-battery')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/\/$/)
  return { context, page }
}

async function openProfiles(page: Page) {
  await openDashboard(page)
  await page
    .getByRole('navigation')
    .getByRole('link', { name: 'Agent configuration', exact: true })
    .click()
  await page.getByRole('link', { name: 'Profiles', exact: true }).click()
  await expect(page).toHaveURL(/\/settings\/agent-configuration\/profiles$/)
}

async function machineByHostname(page: Page, hostname: string) {
  const response = await page.request.get('/api/v1/agent-configuration/overview')
  expect(response.ok()).toBeTruthy()
  const body = (await response.json()) as {
    machines: Array<{ machineId: string; hostname?: string; machineName?: string }>
  }
  const machine = body.machines.find(
    (row) => row.hostname === hostname || row.machineName === hostname,
  )
  if (!machine) throw new Error(`Machine ${hostname} not found`)
  return machine.machineId
}

async function getMachineConfiguration(page: Page, machineId: string) {
  const response = await page.request.get(`/api/v1/machines/${machineId}/configuration`)
  expect(response.ok()).toBeTruthy()
  return (await response.json()) as {
    machineId: string
    version: number
    ownership: string
    profileId: string | null
    profileName: string | null
    overrides: { intervals?: Record<string, number> }
    resolvedConfig: { intervals: Record<string, number> }
  }
}

async function applyMachineProposal(
  page: Page,
  machineId: string,
  proposal: Record<string, unknown>,
) {
  const current = await getMachineConfiguration(page, machineId)
  const previewResponse = await page.request.post(
    `/api/v1/machines/${machineId}/configuration/preview`,
    { data: proposal },
  )
  expect(previewResponse.ok()).toBeTruthy()
  const preview = (await previewResponse.json()) as { fingerprint: string }
  const patch = await page.request.patch(`/api/v1/machines/${machineId}/configuration`, {
    data: {
      ...proposal,
      expectedVersion: current.version,
      previewFingerprint: preview.fingerprint,
      reason: 'E2E stabilization fixture',
    },
  })
  expect(patch.ok()).toBeTruthy()
}

async function createProfile(page: Page, name: string, cpu?: number) {
  const response = await page.request.post('/api/v1/agent-configuration/profiles', {
    data: {
      name,
      description: 'E2E deletion strategy fixture',
      ...(cpu ? { settings: { intervals: { cpu } } } : {}),
    },
  })
  expect(response.ok()).toBeTruthy()
  return (await response.json()) as { id: string; name: string }
}

test('viewer can inspect configuration pages but cannot mutate them', async ({
  browser,
  baseURL,
}) => {
  const { context, page } = await login(browser, baseURL, 'viewer@example.com')
  try {
    await openProfiles(page)
    await expect(
      page.getByText('You have read-only access.', { exact: false }).first(),
    ).toBeVisible()
    await expect(page.getByRole('button', { name: /New profile/ }).first()).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Edit' }).first()).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Delete' }).first()).toBeDisabled()
    mkdirSync(screenshotDir, { recursive: true })
    await page.screenshot({ path: `${screenshotDir}/viewer-profiles-1280x720.png`, fullPage: true })

    const denied = await page.request.post('/api/v1/agent-configuration/profiles', {
      data: { name: 'Viewer forbidden profile' },
    })
    expect(denied.status()).toBe(403)

    await page.getByRole('link', { name: 'Global defaults', exact: true }).click()
    await expect(
      page.getByText('You have read-only access.', { exact: false }).first(),
    ).toBeVisible()
    const machineId = await machineByHostname(page, 'sim-workstation')
    await page.goto(`/machines/${machineId}`)
    await page.getByRole('tab', { name: 'Configuration' }).click()
    await expect(page.getByText('read-only mode', { exact: false }).first()).toBeVisible()
    await expect(page.getByRole('button', { name: 'Centralize machine…' })).toHaveCount(0)
    const deniedConfig = await page.request.patch(`/api/v1/machines/${machineId}/configuration`, {
      data: { mode: 'managed' },
    })
    expect(deniedConfig.status()).toBe(403)
  } finally {
    await context.close()
  }
})

test('stale administrator session requires reauthentication for sensitive changes', async ({
  browser,
  baseURL,
}) => {
  const { context, page } = await login(browser, baseURL, 'stale-admin@example.com')
  try {
    const aged = spawnSync(
      'bun',
      [
        '-e',
        `import { Database } from 'bun:sqlite';
const db = new Database(process.env.DB_PATH);
const row = db.query("SELECT id FROM user WHERE email = ?").get(process.env.EMAIL);
if (!row) throw new Error("user missing");
db.query("UPDATE session SET createdAt = ?, updatedAt = ? WHERE userId = ?").run(Date.now() - 2 * 86_400_000, Date.now() - 2 * 86_400_000, row.id);
db.close();`,
      ],
      {
        env: { ...process.env, DB_PATH: DATABASE_PATH, EMAIL: 'stale-admin@example.com' },
        encoding: 'utf8',
      },
    )
    expect(aged.status).toBe(0)

    await page.goto('/settings/general')
    await expect(page.getByRole('heading', { name: 'General settings' })).toBeVisible()
    await page.getByRole('button', { name: 'Save changes' }).click()
    const banner = page.getByRole('alert').filter({ hasText: 'Reauthentication required' })
    await expect(banner).toBeVisible()
    mkdirSync(screenshotDir, { recursive: true })
    await page.screenshot({ path: `${screenshotDir}/reauth-required-1280x720.png`, fullPage: true })

    await banner.getByRole('button', { name: 'Sign out' }).click()
    await expect(page).toHaveURL(/\/login$/)
    await page.getByLabel('Email').fill('stale-admin@example.com')
    await page.getByLabel('Password').fill('correct-horse-battery')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('heading', { name: 'Infrastructure overview' })).toBeVisible()
    await page.goto('/settings/general')
    await expect(page.getByRole('heading', { name: 'General settings' })).toBeVisible()
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByText('Settings saved').first()).toBeVisible()
  } finally {
    await context.close()
  }
})

test('profile deletion strategies resolve assigned machines explicitly', async ({ page }) => {
  const machineId = await machineByHostname(page, 'sim-ovh-prod')
  const original = await getMachineConfiguration(page, machineId)
  const originalProfileId = original.profileId
  const target = await createProfile(page, 'E2E Reassign Target', 15500)
  const reassignProfile = await createProfile(page, 'E2E Delete Reassign', 14500)
  const overridesProfile = await createProfile(page, 'E2E Delete Overrides', 13500)
  const globalProfile = await createProfile(page, 'E2E Delete Global', 12500)

  try {
    await openProfiles(page)
    const cardFor = (name: string) =>
      page.locator('[data-slot="card"]').filter({ has: page.getByText(name, { exact: true }) })

    // Reassign strategy.
    await applyMachineProposal(page, machineId, {
      mode: 'managed',
      profileId: reassignProfile.id,
    })
    await cardFor(reassignProfile.name).getByRole('button', { name: 'Delete' }).click()
    await expect(page.getByText(`Delete profile “${reassignProfile.name}”?`)).toBeVisible()
    await page.getByLabel('Reassign machines to another profile').check()
    await page.locator('select').selectOption(target.id)
    await page.getByRole('button', { name: 'Delete profile' }).click()
    await expect(cardFor(reassignProfile.name)).toHaveCount(0)
    let config = await getMachineConfiguration(page, machineId)
    expect(config.profileId).toBe(target.id)
    expect(config.resolvedConfig.intervals.cpu).toBe(15500)

    // Keep as overrides strategy.
    await applyMachineProposal(page, machineId, {
      mode: 'managed',
      profileId: overridesProfile.id,
    })
    await cardFor(overridesProfile.name).getByRole('button', { name: 'Delete' }).click()
    await page.getByLabel('Keep this profile’s settings as machine overrides').check()
    await page.getByRole('button', { name: 'Delete profile' }).click()
    await expect(cardFor(overridesProfile.name)).toHaveCount(0)
    config = await getMachineConfiguration(page, machineId)
    expect(config.profileId).toBeNull()
    expect(config.ownership).toBe('managed')
    expect(config.overrides.intervals?.cpu).toBe(13500)
    expect(config.resolvedConfig.intervals.cpu).toBe(13500)

    // Global defaults strategy.
    await applyMachineProposal(page, machineId, {
      mode: 'managed',
      profileId: globalProfile.id,
    })
    await cardFor(globalProfile.name).getByRole('button', { name: 'Delete' }).click()
    await page.getByLabel('Return assigned machines to global defaults').check()
    await page.getByRole('button', { name: 'Delete profile' }).click()
    await expect(cardFor(globalProfile.name)).toHaveCount(0)
    config = await getMachineConfiguration(page, machineId)
    expect(config.profileId).toBeNull()
    expect(config.resolvedConfig.intervals.cpu).not.toBe(12500)
    await page.reload()
    await expect(page.getByText(globalProfile.name, { exact: true })).toHaveCount(0)
  } finally {
    await applyMachineProposal(page, machineId, {
      mode: 'managed',
      profileId: originalProfileId,
      resetOverrides: ['intervals.cpu'],
    }).catch(() => undefined)
    for (const profile of [target, reassignProfile, overridesProfile, globalProfile]) {
      await page.request
        .delete(`/api/v1/agent-configuration/profiles/${profile.id}`)
        .catch(() => null)
    }
  }
})
