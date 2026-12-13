import { expect, test } from '@playwright/test'
import { openDashboard } from './helpers'

test('speedtest panel renders for a selected machine and explains unsupported agents', async ({
  page,
}) => {
  await openDashboard(page)
  await page.getByRole('navigation').getByRole('link', { name: 'Machines', exact: true }).click()
  await page
    .getByRole('link', { name: /SIM-OVH-Production/ })
    .first()
    .click()
  await page.getByRole('tab', { name: 'Speedtest' }).click()
  await expect(page.getByTestId('speedtest-panel')).toBeVisible()
  await expect(page.getByTestId('speedtest-current')).toHaveText('0.0')
  await expect(page.getByRole('button', { name: 'Run speedtest' })).toBeDisabled()
  await expect(page.getByTestId('speedtest-reason')).toContainText(
    'does not advertise the speedtest capability',
  )
  await expect(page.getByText('Speedtest history')).toBeVisible()
  await expect(page.getByText('No speedtests yet')).toBeVisible()
})
