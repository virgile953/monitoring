import { expect, test } from '@playwright/test'
import { openDashboard } from './helpers'

test('agent configuration pages render demo scenarios', async ({ page }) => {
  await openDashboard(page)
  await page
    .getByRole('navigation')
    .getByRole('link', { name: 'Agent configuration', exact: true })
    .click()
  await expect(page).toHaveURL(/\/settings\/agent-configuration$/)
  await expect(page.getByRole('heading', { name: 'Agent configuration' })).toBeVisible()
  await expect(page.getByText('SIM-OVH-Production').first()).toBeVisible()
  await expect(page.getByText('SIM-Homelab').first()).toBeVisible()

  await page.getByRole('link', { name: 'Global defaults', exact: true }).click()
  await expect(page).toHaveURL(/\/settings\/agent-configuration\/global$/)
  await expect(page.getByRole('heading', { name: 'Agent configuration' })).toBeVisible()

  await page.getByRole('link', { name: 'Profiles', exact: true }).click()
  await expect(page).toHaveURL(/\/settings\/agent-configuration\/profiles$/)
  await expect(page.getByText('Demo standard fleet').first()).toBeVisible()

  await page.getByRole('link', { name: 'Synchronization', exact: true }).click()
  await expect(page).toHaveURL(/\/settings\/agent-configuration\/synchronization$/)
  await expect(page.getByText('SIM-Offline-Backup').first()).toBeVisible()
  await expect(page.getByText('SIM-Legacy-Agent').first()).toBeVisible()
})
