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

test('speedtest dialog previews automatic selection and validates overrides', async ({ page }) => {
  await openSpeedtestTab(page, 'SIM-OVH-Production')
  await expect(page.getByRole('button', { name: 'Run speedtest' })).toBeEnabled()
  await page.getByRole('button', { name: 'Run speedtest' }).click()

  const dialog = page.getByTestId('speedtest-dialog')
  await expect(dialog).toBeVisible()
  const summary = page.getByTestId('speedtest-target-summary')
  await expect(summary).toContainText('Automatic selection')
  await expect(summary).toContainText('eligible server')
  await expect(page.getByTestId('speedtest-estimate')).not.toContainText('—')

  await page.getByTestId('speedtest-advanced-toggle').click()
  await expect(page.getByTestId('speedtest-advanced')).toBeVisible()

  await page.getByTestId('speedtest-server-selection').click()
  await page.getByRole('option', { name: 'manual', exact: true }).click()
  await expect(page.getByTestId('speedtest-server')).toBeEnabled()
  await page.getByTestId('speedtest-server').click()
  await page.getByRole('option', { name: /Moji/ }).click()
  await expect(summary).toContainText('Moji')
  await expect(summary).toContainText('iperf3.moji.fr')

  await page.getByTestId('speedtest-port').fill('5202-5200')
  await expect(page.getByTestId('speedtest-validation')).toContainText('Reversed port range')
  await expect(page.getByTestId('speedtest-start')).toBeDisabled()
  await page.getByTestId('speedtest-port').fill('5202,5207,5204-5209')
  await expect(page.getByTestId('speedtest-validation')).not.toBeVisible()

  await page.getByTestId('speedtest-source').click()
  const offline = page.getByRole('option', { name: /SIM-Offline-Backup/ })
  await expect(offline).toHaveAttribute('aria-disabled', 'true')
  await page.getByRole('option', { name: /SIM-OCI-Free/ }).click()
  await expect(dialog).toContainText('SIM-OCI-Free')

  await page.getByTestId('speedtest-provider').click()
  await page.getByRole('option', { name: 'Custom iPerf3 target' }).click()
  await page.locator('#speedtest-custom-host').fill('not a valid host')
  await expect(page.getByTestId('speedtest-validation')).toContainText(/valid hostname/i)
  await page.locator('#speedtest-custom-host').fill('speed.example.net')
  await page.locator('#speedtest-custom-ports').fill('5200-5209')
  await expect(summary).toContainText('Custom server')
  await expect(summary).toContainText('speed.example.net')

  await page.getByTestId('speedtest-provider').click()
  await page.getByRole('option', { name: 'Internal HTTP (alternative)' }).click()
  await expect(dialog).toContainText('Internal HTTP measures')
  await expect(summary).toContainText('Monitoring server')

  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
})

test('speedtest settings page manages the registry and port preview', async ({ page }) => {
  await openDashboard(page)
  await page.getByRole('navigation').getByRole('link', { name: 'Speedtests' }).click()
  await expect(page.getByRole('heading', { name: 'Speedtest settings' })).toBeVisible()
  await expect(page.getByText('General configuration')).toBeVisible()
  await expect(page.getByText('Server and port selection')).toBeVisible()
  await expect(page.getByText('External server registry')).toBeVisible()
  await expect(page.getByText('Resource limits and safety')).toBeVisible()
  await expect(page.getByText('Moji', { exact: true }).first()).toBeVisible()
  await expect(page.getByText('Scaleway IPv4', { exact: true })).toBeVisible()
  await expect(page.getByText('OVHcloud Erith', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Add server' }).click()
  await expect(page.getByRole('dialog')).toContainText('Add server')
  await page.getByTestId('server-form-id').fill('e2e-server')
  await page.getByTestId('server-form-name').fill('E2E server')
  await page.getByTestId('server-form-host').fill('speed.example.net')
  await page.getByTestId('server-form-ports').fill('5200-5209, 5215')
  await expect(page.getByRole('dialog')).toContainText('11 valid ports')
  await page.getByTestId('server-form-save').click()
  await expect(page.getByRole('cell', { name: 'E2E server' })).toBeVisible()

  await page.getByRole('button', { name: 'Reset registry' }).click()
  await expect(page.getByRole('dialog')).toContainText('Type RESET')
  await page.getByRole('button', { name: 'Cancel' }).click()
})
