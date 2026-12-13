import { expect, test } from '@playwright/test'
import { openDashboard } from './helpers'

async function openSpeedtestTab(page: Parameters<typeof openDashboard>[0], machineName: string) {
  await openDashboard(page)
  await page.getByRole('navigation').getByRole('link', { name: 'Machines', exact: true }).click()
  await page
    .getByRole('link', { name: new RegExp(machineName) })
    .first()
    .click()
  await page.getByRole('tab', { name: 'Speedtest' }).click()
  await expect(page.getByTestId('speedtest-panel')).toBeVisible()
}

test('speedtest panel explains agents without the speedtest capability', async ({ page }) => {
  await openSpeedtestTab(page, 'SIM-Workstation')
  await expect(page.getByTestId('speedtest-current')).toHaveText('0.0')
  await expect(page.getByRole('button', { name: 'Run speedtest' })).toBeDisabled()
  await expect(page.getByTestId('speedtest-reason')).toContainText(
    'does not advertise the speedtest capability',
  )
  await expect(page.getByText('Speedtest history')).toBeVisible()
  await expect(page.getByText('No speedtests yet')).toBeVisible()
})

test('advanced dialog switches provider and disables offline source machines', async ({ page }) => {
  await openSpeedtestTab(page, 'SIM-OVH-Production')
  await expect(page.getByRole('button', { name: 'Run speedtest' })).toBeEnabled()
  await page.getByRole('button', { name: 'Run speedtest' }).click()

  const dialog = page.getByTestId('speedtest-dialog')
  await expect(dialog).toBeVisible()
  const summary = page.getByTestId('speedtest-target-summary')
  await expect(summary).toContainText('Scaleway – Vitry')
  await expect(summary).toContainText('100 Gbps')
  await expect(summary).toContainText('ping.online.net:5200')
  await expect(page.getByTestId('speedtest-start')).toBeEnabled()

  await page.getByTestId('speedtest-advanced-toggle').click()
  await expect(page.getByTestId('speedtest-advanced')).toBeVisible()

  await page.getByTestId('speedtest-provider').click()
  const moji = page.getByRole('option', { name: /Moji – Île-de-France/ })
  await expect(moji).toContainText('100 Gbps')
  await expect(moji).toContainText('iperf3.moji.fr:5200')
  await expect(moji).toContainText('ports 5200–5240')
  await moji.click()
  await expect(summary).toContainText('Moji – Île-de-France')
  await expect(summary).toContainText('iperf3.moji.fr:5200')

  await page.getByTestId('speedtest-source').click()
  const offline = page.getByRole('option', { name: /SIM-Offline-Backup/ })
  await expect(offline).toHaveAttribute('aria-disabled', 'true')
  await page.getByRole('option', { name: /SIM-OCI-Free/ }).click()
  await expect(dialog).toContainText('Source:')
  await expect(dialog).toContainText('SIM-OCI-Free')

  await page.getByTestId('speedtest-duration').fill('1')
  await expect(page.getByTestId('speedtest-validation')).toContainText('between 3 and 30')
  await expect(page.getByTestId('speedtest-start')).toBeDisabled()
  await page.getByTestId('speedtest-duration').fill('10')

  await page.getByTestId('speedtest-provider').click()
  await page.getByRole('option', { name: /Custom server/ }).click()
  await page.getByTestId('speedtest-custom-address').fill('speed.example.net:5200')
  await expect(summary).toContainText('Custom server')
  await expect(summary).toContainText('speed.example.net:5200')
  await expect(page.getByTestId('speedtest-start')).toBeEnabled()

  await page.getByTestId('speedtest-custom-address').fill('not a valid target')
  await expect(page.getByTestId('speedtest-validation')).toContainText('Enter a host and port')
  await expect(page.getByTestId('speedtest-start')).toBeDisabled()

  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
})
