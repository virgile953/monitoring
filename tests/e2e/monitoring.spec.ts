import { expect, test } from '@playwright/test'
import { openDashboard } from './helpers'

test('overview shows simulated infrastructure and live telemetry', async ({ page }) => {
  await openDashboard(page)
  await expect(page.getByText('SIM-OVH-Production').first()).toBeVisible()
  await expect(page.getByText('SIM-OCI-Free').first()).toBeVisible()
  await expect(page.getByText(/CPU capacity/i).first()).toBeVisible()
  await expect(page.getByText(/Network throughput/i).first()).toBeVisible()
})

test('machine list opens a real detail page with tabs', async ({ page }) => {
  await openDashboard(page)
  await page.getByRole('link', { name: 'Machines' }).click()
  await expect(page.getByRole('heading', { name: 'Machines' })).toBeVisible()
  await page.getByRole('link', { name: 'SIM-OVH-Production' }).click()
  await expect(page.getByRole('heading', { name: 'SIM-OVH-Production' })).toBeVisible()
  await page.getByRole('tab', { name: 'CPU & memory' }).click()
  await expect(page.getByText('CPU utilization').first()).toBeVisible()
  await page.getByRole('tab', { name: 'Processes' }).click()
  await expect(page.getByLabel('Filter processes')).toBeVisible()
  await expect(page.getByText('postgres').first()).toBeVisible()
  await page.getByText('postgres').first().click()
  await expect(page.getByText('Resident memory')).toBeVisible()
  await expect(page.getByText(/PID 1001/)).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('tab', { name: 'Storage' }).click()
  await expect(page.getByText('Filesystem utilization').first()).toBeVisible()
  await page.getByRole('tab', { name: 'Network' }).click()
  await expect(page.getByText('Throughput').first()).toBeVisible()
})

test('machine history is stable across renders and follows the selected range', async ({
  page,
}) => {
  const historyRequests: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('/history?')) historyRequests.push(request.url())
  })
  await openDashboard(page)
  await page.getByRole('link', { name: 'Machines' }).click()
  await page.getByRole('link', { name: 'SIM-OVH-Production' }).click()
  await expect(page.getByRole('heading', { name: 'SIM-OVH-Production' })).toBeVisible()
  await expect(page.getByText(/resolution ·/)).toBeVisible()
  await page.waitForTimeout(2000)
  expect(historyRequests.length).toBeLessThan(6)

  await page.getByLabel('Time range').click()
  await page.getByRole('option', { name: 'Last 5 minutes' }).click()
  await expect(page.getByText(/5s resolution/)).toBeVisible()

  const cpuChart = page.locator('[aria-label="CPU history"]')
  await page.getByRole('tab', { name: 'CPU & memory' }).click()
  await expect(cpuChart).toBeVisible()
  await cpuChart.hover({ position: { x: 220, y: 80 } })
  const tooltip = page.locator('.monitoring-chart-tooltip')
  await expect(tooltip).toBeVisible()
  await expect(tooltip).toContainText('CPU')
  await expect(tooltip).not.toContainText(/\d{4}-\d{2}-\d{2}T/)

  await page.getByRole('tab', { name: 'Storage' }).click()
  await expect(page.getByText('Filesystem utilization')).toBeVisible()
  await expect(page.locator('[aria-label="Storage history"]')).toBeVisible()
  await page.getByRole('tab', { name: 'Network' }).click()
  await expect(page.locator('[aria-label="Network history"]')).toBeVisible()
  await expect(page.getByText(/resolution ·/)).toBeVisible()
})

test('machine range and tab preferences survive refresh and respect global scope', async ({
  page,
}) => {
  await openDashboard(page)
  await page.getByRole('navigation').getByRole('link', { name: 'Machines', exact: true }).click()
  await page.getByRole('link', { name: 'SIM-OVH-Production' }).click()
  await expect(page.getByRole('heading', { name: 'SIM-OVH-Production' })).toBeVisible()

  await page.getByLabel('Time range').click()
  await page.getByRole('option', { name: 'Last 6 hours' }).click()
  await expect(page.getByLabel('Time range')).toContainText('Last 6 hours')
  await page.getByRole('tab', { name: 'Storage' }).click()
  await expect(page.getByText('Filesystem utilization').first()).toBeVisible()

  await page.reload()
  await expect(page.getByRole('heading', { name: 'SIM-OVH-Production' })).toBeVisible()
  await expect(page.getByLabel('Time range')).toContainText('Last 6 hours')
  await expect(page.getByText('Filesystem utilization').first()).toBeVisible()

  await page.getByRole('navigation').getByRole('link', { name: 'Machines', exact: true }).click()
  await page.getByRole('link', { name: 'SIM-OCI-Free' }).click()
  await expect(page.getByRole('heading', { name: 'SIM-OCI-Free' })).toBeVisible()
  await expect(page.getByLabel('Time range')).toContainText('Last 6 hours')
  await expect(page.getByRole('tab', { name: 'Overview' })).toHaveAttribute('data-state', 'active')

  await page.getByRole('switch', { name: 'Apply this range to all machines' }).click()
  await page.getByLabel('Time range').click()
  await page.getByRole('option', { name: 'Last 15 minutes' }).click()
  await expect(page.getByLabel('Time range')).toContainText('Last 15 minutes')

  await page.getByRole('navigation').getByRole('link', { name: 'Machines', exact: true }).click()
  await page.getByRole('link', { name: 'SIM-OVH-Production' }).click()
  await expect(page.getByLabel('Time range')).toContainText('Last 6 hours')
  await expect(page.getByText('Filesystem utilization').first()).toBeVisible()
})

test('alerts, network and services pages load server data', async ({ page }) => {
  await openDashboard(page)
  await page.getByRole('navigation').getByRole('link', { name: 'Network', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Network' })).toBeVisible()
  await page.getByRole('button', { name: 'About Accounting' }).hover()
  await expect(page.getByText(/An interval is marked incomplete/)).toBeVisible()
  await page.getByRole('navigation').getByRole('link', { name: 'Services', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Services' })).toBeVisible()
  await page.getByRole('navigation').getByRole('link', { name: 'Alerts', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Alerts' })).toBeVisible()
})

test('command palette opens and navigates', async ({ page }) => {
  await openDashboard(page)
  await page.keyboard.press('Control+k')
  const input = page.getByPlaceholder('Search pages and machines...')
  await expect(input).toBeVisible()
  await input.fill('Network')
  const option = page.getByRole('option', { name: /Network/ }).first()
  await expect(option).toBeVisible()
  await option.click()
  await expect(page).toHaveURL(/\/network$/)
  await expect(page.getByRole('heading', { name: 'Network' })).toBeVisible()
})
