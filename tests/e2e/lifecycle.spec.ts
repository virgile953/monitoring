import { expect, test } from '@playwright/test'
import { openDashboard } from './helpers'

test('machine lifecycle tabs expose controlled actions and SSH management', async ({ page }) => {
  await openDashboard(page)
  await page.getByRole('navigation').getByRole('link', { name: 'Machines', exact: true }).click()
  await page
    .getByRole('link', { name: /SIM-OVH-Production/ })
    .first()
    .click()
  await page.getByRole('tab', { name: 'Operations' }).click()
  await expect(page.getByText('Controlled actions')).toBeVisible()
  await expect(page.getByText('Recent operations')).toBeVisible()
  await page.getByRole('tab', { name: 'Agent & SSH' }).click()
  await expect(page.getByText('Agent lifecycle')).toBeVisible()
  await expect(page.getByText('SSH management')).toBeVisible()
  await expect(page.getByText('Action allowlist')).toBeVisible()
  await expect(page.getByText('Private key file', { exact: true })).toBeVisible()
  await expect(page.getByText('SSH host', { exact: true })).toBeVisible()
})

test('Go agent release is shown as stable', async ({ page }) => {
  await openDashboard(page)
  await page
    .getByRole('navigation')
    .getByRole('link', { name: 'Agent versions', exact: true })
    .click()
  const goRelease = page.locator('[data-slot="card"]').filter({ hasText: '0.6.3' }).first()
  await expect(goRelease).toBeVisible()
  await expect(goRelease.getByText('stable')).toBeVisible()
  await expect(goRelease.getByText('unverified')).toHaveCount(0)
  await expect(page.getByText('experimental')).toHaveCount(0)
})

test('agent fleet and distributed latency panels render', async ({ page }) => {
  await openDashboard(page)
  await page
    .getByRole('navigation')
    .getByRole('link', { name: 'Agent versions', exact: true })
    .click()
  await page.getByRole('tab', { name: 'Fleet' }).click()
  await expect(page.getByText('Fleet agent state')).toBeVisible()
  await expect(page.getByText('SIM-OVH-Production')).toBeVisible()
  await page.getByRole('navigation').getByRole('link', { name: 'Network', exact: true }).click()
  await expect(page.getByText('Connectivity latency')).toBeVisible()
  await expect(page.getByText('Latency measurement targets')).toBeVisible()
})
