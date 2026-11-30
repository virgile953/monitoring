import { expect, test } from '@playwright/test'
import { openDashboard } from './helpers'

test('settings pages render persisted configuration', async ({ page }) => {
  await openDashboard(page)
  await page.getByRole('navigation').getByRole('link', { name: 'General', exact: true }).click()
  await expect(page.getByRole('heading', { name: /General/i })).toBeVisible()
  await page
    .getByRole('navigation')
    .getByRole('link', { name: 'Data retention', exact: true })
    .click()
  await expect(page.getByRole('heading', { name: /Retention/i })).toBeVisible()
  await page
    .getByRole('navigation')
    .getByRole('link', { name: 'Provider quotas', exact: true })
    .click()
  await expect(page.getByRole('heading', { name: /Provider quotas/i })).toBeVisible()
  await page
    .getByRole('navigation')
    .getByRole('link', { name: 'Agent deployments', exact: true })
    .click()
  await expect(page.getByRole('heading', { name: /Agent deployments/i })).toBeVisible()
})

test('mobile layout exposes navigation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openDashboard(page)
  await page.getByRole('button', { name: /open navigation/i }).click()
  await expect(page.getByRole('link', { name: 'Machines' })).toBeVisible()
})

test('password change form validates the current password', async ({ page }) => {
  await openDashboard(page)
  await page
    .getByRole('navigation')
    .getByRole('link', { name: 'Authentication', exact: true })
    .click()
  await expect(page.getByLabel('Current password')).toBeVisible()
  await page.getByLabel('Current password').fill('definitely-not-the-current-password')
  await page.getByLabel('New password', { exact: true }).fill('correct-horse-battery-staple')
  await page.getByLabel('Confirm new password').fill('correct-horse-battery-staple')
  await page.getByRole('button', { name: 'Change password' }).click()
  await expect(page.getByRole('alert')).toContainText(/password/i)
})
