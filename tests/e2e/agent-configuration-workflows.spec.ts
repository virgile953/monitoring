import { mkdirSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import { openDashboard } from './helpers'

const screenshotDir = '/tmp/opencode/phase76-screenshots'

test.describe.configure({ mode: 'serial' })

async function openAgentConfiguration(page: Page) {
  await openDashboard(page)
  await page
    .getByRole('navigation')
    .getByRole('link', { name: 'Agent configuration', exact: true })
    .click()
  await expect(page).toHaveURL(/\/settings\/agent-configuration$/)
}

async function openProfiles(page: Page) {
  await openAgentConfiguration(page)
  await page.getByRole('link', { name: 'Profiles', exact: true }).click()
  await expect(page).toHaveURL(/\/settings\/agent-configuration\/profiles$/)
}

async function openMachineConfiguration(page: Page, machineName: string) {
  await openAgentConfiguration(page)
  await page.getByRole('link', { name: machineName, exact: true }).first().click()
  await expect(page).toHaveURL(/\/machines\//)
  await page.getByRole('tab', { name: 'Configuration' }).click()
  await expect(page.getByText('Ownership and delivery').first()).toBeVisible()
}

async function confirmPreviewAndWaitForSave(page: Page) {
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Review configuration change')).toBeVisible()
  const responsePromise = page
    .waitForResponse(
      (response) =>
        response.url().includes('/configuration') &&
        !['GET', 'OPTIONS'].includes(response.request().method()) &&
        !response.url().endsWith('/preview'),
      { timeout: 10_000 },
    )
    .catch(() => null)
  await dialog.getByRole('button', { name: 'Confirm and apply' }).click()
  const response = await responsePromise
  if (response && !response.ok()) {
    throw new Error(`Configuration mutation failed: ${response.status()} ${await response.text()}`)
  }
  await expect(dialog).toBeHidden()
}

async function getMachineConfiguration(page: Page, machineName: string) {
  const overview = await page.request.get('/api/v1/agent-configuration/overview')
  expect(overview.ok()).toBeTruthy()
  const data = (await overview.json()) as {
    machines: Array<{ machineId: string; machineName: string }>
  }
  const machine = data.machines.find((row) => row.machineName === machineName)
  if (!machine) throw new Error(`Machine ${machineName} not found`)
  const config = await page.request.get(`/api/v1/machines/${machine.machineId}/configuration`)
  expect(config.ok()).toBeTruthy()
  return (await config.json()) as {
    machineId: string
    version: number
    ownership: string
    profileId: string | null
    profileName: string | null
    desiredRevision: number
    deliveryStatus: string
    overrides: { intervals?: Record<string, number>; monitoredServices?: string[] }
    resolvedConfig: { intervals: Record<string, number>; enabledCollectors: string[] }
    origins: Record<string, string>
  }
}

test('profile create, edit, duplicate independently, persist, and delete', async ({ page }) => {
  await openProfiles(page)
  await page
    .getByRole('button', { name: /New profile/ })
    .first()
    .click()
  await page.locator('#profile-name').fill('E2E Profile')
  await page.locator('#profile-description').fill('Created by browser workflow')
  await page.locator('#collector-interval-cpu').fill('14000')
  await page.getByRole('switch', { name: 'Enable Docker' }).click()
  await page.getByRole('button', { name: 'Review impact' }).click()
  await expect(page.getByText('Impact preview', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Save profile' }).click()
  await expect(page.getByText('Profile created').first()).toBeVisible()
  await page.getByRole('button', { name: 'Back', exact: true }).click()

  const originalCard = page
    .locator('[data-slot="card"]')
    .filter({ has: page.getByText('E2E Profile', { exact: true }) })
  await expect(originalCard).toBeVisible()
  await originalCard.getByRole('button', { name: 'Duplicate' }).click()
  await expect(page.getByText('Edit “E2E Profile (copy)”')).toBeVisible()
  await expect(page.locator('#profile-name')).toHaveValue('E2E Profile (copy)')
  await page.locator('#collector-interval-cpu').fill('17000')
  await page.getByRole('button', { name: 'Review impact' }).click()
  await expect(page.getByText('Profile impact preview')).toBeVisible()
  await page.getByRole('button', { name: 'Save profile' }).click()
  await expect(page.getByText('Profile saved').first()).toBeVisible()
  await page.getByRole('button', { name: 'Back', exact: true }).click()

  const profilesResponse = await page.request.get('/api/v1/agent-configuration/profiles')
  expect(profilesResponse.ok()).toBeTruthy()
  const { profiles } = (await profilesResponse.json()) as {
    profiles: Array<{
      id: string
      name: string
      settings: {
        intervals?: Record<string, number>
        enabledCollectors?: string[]
      }
    }>
  }
  const original = profiles.find((profile) => profile.name === 'E2E Profile')
  const copy = profiles.find((profile) => profile.name === 'E2E Profile (copy)')
  expect(original?.settings.intervals?.cpu).toBe(14000)
  expect(original?.settings.enabledCollectors).not.toContain('docker')
  expect(copy?.settings.intervals?.cpu).toBe(17000)

  const copyCard = page
    .locator('[data-slot="card"]')
    .filter({ has: page.getByText('E2E Profile (copy)', { exact: true }) })
  await copyCard.getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByText('Delete profile “E2E Profile (copy)”?')).toBeVisible()
  await page.getByRole('button', { name: 'Delete profile' }).click()
  await expect(page.getByText('E2E Profile (copy)', { exact: true })).toHaveCount(0)

  // Reload confirms the profile persists.
  await page.reload()
  await expect(page.getByText('E2E Profile', { exact: true })).toBeVisible()
})

test('centralize machine, assign profile, override, rollback and restore local', async ({
  page,
}) => {
  await openMachineConfiguration(page, 'SIM-Workstation')
  await page.getByRole('button', { name: 'Centralize machine…' }).click()
  await confirmPreviewAndWaitForSave(page)
  await expect(page.getByText('Centrally managed').first()).toBeVisible()
  await expect(page.getByText('Synchronized').first()).toBeVisible()

  const overridesCard = page
    .locator('[data-slot="card"]')
    .filter({ hasText: 'Profile and machine overrides' })
  await overridesCard.getByRole('combobox').click()
  await page.getByRole('option', { name: 'E2E Profile' }).click()
  await confirmPreviewAndWaitForSave(page)
  let config = await getMachineConfiguration(page, 'SIM-Workstation')
  expect(config.ownership).toBe('managed')
  expect(config.profileName).toBe('E2E Profile')
  expect(config.resolvedConfig.intervals.cpu).toBe(14000)

  await page.locator('#collector-interval-cpu').fill('16000')
  await overridesCard.getByRole('button', { name: 'Preview override changes' }).click()
  await confirmPreviewAndWaitForSave(page)
  config = await getMachineConfiguration(page, 'SIM-Workstation')
  expect(config.overrides.intervals?.cpu).toBe(16000)
  expect(config.resolvedConfig.intervals.cpu).toBe(16000)
  expect(config.origins['intervals.cpu']).toBe('machine')

  const historyCard = page.locator('[data-slot="card"]').filter({ hasText: 'Revision history' })
  const revisionOneRow = historyCard
    .locator('tbody tr')
    .filter({ has: page.getByRole('cell', { name: '1', exact: true }) })
  await revisionOneRow.getByRole('button', { name: 'Preview rollback' }).click()
  await confirmPreviewAndWaitForSave(page)
  config = await getMachineConfiguration(page, 'SIM-Workstation')
  expect(config.desiredRevision).toBe(4)
  expect(config.resolvedConfig.intervals.cpu).toBe(5000)
  await expect(historyCard.locator('tbody tr')).toHaveCount(4)
  await expect(revisionOneRow).toBeVisible()

  await page.getByRole('button', { name: 'Return to local configuration…' }).click()
  await confirmPreviewAndWaitForSave(page)
  config = await getMachineConfiguration(page, 'SIM-Workstation')
  expect(config.ownership).toBe('local')
  expect(config.deliveryStatus).toBe('local')
  await page.reload()
  await page.getByRole('tab', { name: 'Configuration' }).click()
  await expect(page.getByText('Locally configured').first()).toBeVisible()
})

test('dirty machine draft survives a concurrent admin update and resolves explicitly', async ({
  browser,
  baseURL,
}) => {
  const storageState = 'tests/e2e/.auth/admin.json'
  const contextA = await browser.newContext({ baseURL, storageState })
  const contextB = await browser.newContext({ baseURL, storageState })
  const pageA = await contextA.newPage()
  const pageB = await contextB.newPage()
  try {
    await openMachineConfiguration(pageA, 'SIM-OCI-Free')
    const cardA = pageA
      .locator('[data-slot="card"]')
      .filter({ hasText: 'Profile and machine overrides' })
    await pageA.locator('#collector-interval-cpu').fill('18000')
    await expect(pageA.getByTestId('configuration-unsaved-badge')).toBeVisible()

    await openMachineConfiguration(pageB, 'SIM-OCI-Free')
    const cardB = pageB
      .locator('[data-slot="card"]')
      .filter({ hasText: 'Profile and machine overrides' })
    await cardB.getByPlaceholder(/ssh\.service/).fill('nginx.service')
    await cardB.getByRole('button', { name: 'Preview override changes' }).click()
    await confirmPreviewAndWaitForSave(pageB)

    const notice = pageA.getByTestId('configuration-conflict-notice')
    await expect(notice).toBeVisible()
    await expect(notice).toContainText(
      'This configuration changed while you were editing it. Your unsaved changes have been preserved.',
    )
    mkdirSync(screenshotDir, { recursive: true })
    await pageA.screenshot({
      path: `${screenshotDir}/conflict-notice-1280x720.png`,
      fullPage: true,
    })
    await expect(pageA.locator('#collector-interval-cpu')).toHaveValue('18000')
    await expect(cardA.getByRole('button', { name: 'Preview override changes' })).toBeDisabled()
    await notice.getByTestId('conflict-reapply').click()
    await expect(notice).toBeHidden()
    await expect(pageA.locator('#collector-interval-cpu')).toHaveValue('18000')
    await cardA.getByRole('button', { name: 'Preview override changes' }).click()
    await confirmPreviewAndWaitForSave(pageA)
    let config = await getMachineConfiguration(pageA, 'SIM-OCI-Free')
    expect(config.overrides.intervals?.cpu).toBe(18000)
    expect(config.overrides.monitoredServices).toEqual(['nginx.service'])
    expect(config.resolvedConfig.intervals.cpu).toBe(18000)

    // Conflicting field: another admin changes CPU; A's draft is preserved
    // with explicit conflict guidance and Reload latest discards it.
    await pageA.locator('#collector-interval-cpu').fill('19000')
    await pageB.locator('#collector-interval-cpu').fill('20000')
    await cardB.getByRole('button', { name: 'Preview override changes' }).click()
    await confirmPreviewAndWaitForSave(pageB)
    await expect(notice).toBeVisible()
    await expect(notice).toContainText('Conflicting field(s)')
    await expect(notice).toContainText('CPU')
    await expect(pageA.locator('#collector-interval-cpu')).toHaveValue('19000')
    await notice.getByTestId('conflict-reload-latest').click()
    await expect(notice).toBeHidden()
    await expect(pageA.locator('#collector-interval-cpu')).toHaveValue('20000')
    config = await getMachineConfiguration(pageA, 'SIM-OCI-Free')
    expect(config.overrides.intervals?.cpu).toBe(20000)
  } finally {
    await contextA.close()
    await contextB.close()
  }
})

test('bulk preview/apply reports unsupported machines honestly and preserves follow-up selection', async ({
  page,
}) => {
  await openAgentConfiguration(page)
  await page.getByRole('checkbox', { name: 'Select SIM-Workstation' }).check()
  await page.getByRole('checkbox', { name: 'Select SIM-Legacy-Agent' }).check()
  const bulk = page.getByTestId('bulk-configuration-card')
  await bulk.locator('#bulk-reason').fill('Browser bulk workflow')
  await bulk.getByRole('button', { name: 'Preview (2 selected)' }).click()
  const preview = page.getByTestId('bulk-preview')
  await expect(preview).toBeVisible()
  await expect(preview).toContainText('SIM-Workstation')
  await expect(preview).toContainText('SIM-Legacy-Agent')
  await expect(preview).toContainText('changed')
  await expect(preview).toContainText('error')
  await bulk.getByRole('button', { name: 'Confirm and apply' }).click()
  const applied = page.getByTestId('bulk-applied')
  await expect(applied).toBeVisible()
  await expect(applied).toContainText('1 changed')
  await expect(applied).toContainText('1 failed')
  await expect(page.getByRole('checkbox', { name: 'Select SIM-Legacy-Agent' })).toBeChecked()
  await expect(page.getByRole('checkbox', { name: 'Select SIM-Workstation' })).not.toBeChecked()
  let config = await getMachineConfiguration(page, 'SIM-Workstation')
  expect(config.ownership).toBe('managed')

  // Restore local state through a second bulk operation.
  await page.getByRole('checkbox', { name: 'Select SIM-Legacy-Agent' }).uncheck()
  await page.getByRole('checkbox', { name: 'Select SIM-Workstation' }).check()
  await bulk.locator('#bulk-action').selectOption('set-mode-local')
  await bulk.getByRole('button', { name: 'Preview (1 selected)' }).click()
  await expect(page.getByTestId('bulk-preview')).toBeVisible()
  await bulk.getByRole('button', { name: 'Confirm and apply' }).click()
  await expect(page.getByTestId('bulk-applied')).toContainText('1 changed')
  config = await getMachineConfiguration(page, 'SIM-Workstation')
  expect(config.ownership).toBe('local')
})

test('rejected config retries honestly and offline config stays pending', async ({ page }) => {
  await openMachineConfiguration(page, 'SIM-Homelab')
  await expect(page.getByText('Rejected').first()).toBeVisible()
  await expect(page.getByText('invalid_interval').first()).toBeVisible()
  mkdirSync(screenshotDir, { recursive: true })
  await page.screenshot({ path: `${screenshotDir}/rejected-1280x720.png`, fullPage: true })
  await page.getByRole('button', { name: 'Retry delivery' }).click()
  await expect(page.getByText('Delivery retry queued').first()).toBeVisible()
  const homelab = await getMachineConfiguration(page, 'SIM-Homelab')
  expect(homelab.deliveryStatus).toBe('synchronized')

  await openMachineConfiguration(page, 'SIM-Offline-Backup')
  await expect(page.getByText('Offline — pending delivery').first()).toBeVisible()
  await page.screenshot({ path: `${screenshotDir}/offline-1280x720.png`, fullPage: true })
  await page.locator('#collector-interval-cpu').fill('18000')
  const card = page
    .locator('[data-slot="card"]')
    .filter({ hasText: 'Profile and machine overrides' })
  await card.getByRole('button', { name: 'Preview override changes' }).click()
  await confirmPreviewAndWaitForSave(page)
  const offline = await getMachineConfiguration(page, 'SIM-Offline-Backup')
  expect(offline.deliveryStatus).toBe('pending-reconnect')
  expect(offline.overrides.intervals?.cpu).toBe(18000)
  expect(offline.desiredRevision).toBeGreaterThanOrEqual(2)
})

test('enable Docker collection from machine configuration and bulk overview', async ({ page }) => {
  await openMachineConfiguration(page, 'SIM-OCI-Free')
  const initial = await getMachineConfiguration(page, 'SIM-OCI-Free')
  expect(initial.resolvedConfig.enabledCollectors).not.toContain('docker')
  await page.getByRole('button', { name: 'Enable Docker collection…' }).click()
  await confirmPreviewAndWaitForSave(page)
  const quick = await getMachineConfiguration(page, 'SIM-OCI-Free')
  expect(quick.resolvedConfig.enabledCollectors).toContain('docker')

  await openAgentConfiguration(page)
  await page.getByRole('checkbox', { name: 'Select SIM-OVH-Production' }).check()
  const bulk = page.getByTestId('bulk-configuration-card')
  await bulk.locator('#bulk-action').selectOption('enable-docker')
  await bulk.getByRole('button', { name: 'Preview (1 selected)' }).click()
  const preview = page.getByTestId('bulk-preview')
  await expect(preview).toBeVisible()
  await expect(preview).toContainText('SIM-OVH-Production')
  await expect(preview).toContainText('changed')
  await bulk.getByRole('button', { name: 'Confirm and apply' }).click()
  await expect(page.getByTestId('bulk-applied')).toContainText('1 changed')
  const bulkEnabled = await getMachineConfiguration(page, 'SIM-OVH-Production')
  expect(bulkEnabled.resolvedConfig.enabledCollectors).toContain('docker')
})
