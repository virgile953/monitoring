import { mkdirSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'

const outputDir = process.env.CAPTURE_CONFIG_SCREENSHOTS_DIR ?? '/tmp/opencode/phase76-screenshots'

async function openConfiguration(page: Page) {
  await page.goto('/settings/agent-configuration')
  await expect(page.getByRole('heading', { name: 'Agent configuration' })).toBeVisible()
}

test('capture configuration screens across viewports and themes', async ({ page }) => {
  test.skip(
    !process.env.CAPTURE_CONFIG_SCREENSHOTS,
    'Set CAPTURE_CONFIG_SCREENSHOTS=1 to capture transient visual artifacts',
  )
  test.setTimeout(120_000)
  mkdirSync(outputDir, { recursive: true })
  const viewports = [
    { width: 1440, height: 900, label: '1440x900' },
    { width: 1280, height: 720, label: '1280x720' },
    { width: 768, height: 1024, label: '768x1024' },
    { width: 390, height: 844, label: '390x844' },
  ]
  for (const viewport of viewports) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height })
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme })
      await openConfiguration(page)
      await page.screenshot({
        path: `${outputDir}/overview-${viewport.label}-${scheme}.png`,
        fullPage: true,
      })
      await page.getByRole('link', { name: 'Profiles', exact: true }).click()
      await page
        .getByRole('button', { name: /New profile/ })
        .first()
        .click()
      await page.locator('#profile-name').fill('Visual profile')
      await page.locator('#collector-interval-cpu').fill('12000')
      await page.screenshot({
        path: `${outputDir}/profile-editor-${viewport.label}-${scheme}.png`,
        fullPage: true,
      })
      await openConfiguration(page)
      await page.getByRole('link', { name: 'SIM-OCI-Free', exact: true }).first().click()
      await page.getByRole('tab', { name: 'Configuration' }).click()
      await expect(page.getByText('Ownership and delivery').first()).toBeVisible()
      await page.screenshot({
        path: `${outputDir}/machine-configuration-${viewport.label}-${scheme}.png`,
        fullPage: true,
      })
    }
  }

  await page.setViewportSize({ width: 1280, height: 720 })
  await page.emulateMedia({ colorScheme: 'light' })
  await openConfiguration(page)
  await page.getByRole('checkbox', { name: 'Select SIM-Workstation' }).check()
  await page.getByRole('checkbox', { name: 'Select SIM-Legacy-Agent' }).check()
  const bulk = page.getByTestId('bulk-configuration-card')
  await bulk.getByRole('button', { name: 'Preview (2 selected)' }).click()
  await expect(page.getByTestId('bulk-preview')).toBeVisible()
  await page.screenshot({
    path: `${outputDir}/bulk-preview-1280x720-light.png`,
    fullPage: true,
  })

  await openConfiguration(page)
  await page.getByRole('link', { name: 'SIM-Offline-Backup', exact: true }).first().click()
  await page.getByRole('tab', { name: 'Configuration' }).click()
  await page.locator('#collector-interval-cpu').fill('18000')
  const card = page
    .locator('[data-slot="card"]')
    .filter({ hasText: 'Profile and machine overrides' })
  await card.getByRole('button', { name: 'Preview override changes' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.screenshot({ path: `${outputDir}/preview-dialog-1280x720-light.png` })
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()

  await openConfiguration(page)
  await page.getByRole('link', { name: 'SIM-OCI-Free', exact: true }).first().click()
  await page.getByRole('tab', { name: 'Configuration' }).click()
  const history = page.locator('[data-slot="card"]').filter({ hasText: 'Revision history' })
  await history.getByRole('button', { name: 'Preview rollback' }).first().click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.screenshot({ path: `${outputDir}/rollback-dialog-1280x720-light.png` })
})
