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
  await page.getByRole('tab', { name: 'Storage' }).click()
  await expect(page.getByText('Filesystem utilization').first()).toBeVisible()
  await page.getByRole('tab', { name: 'Network' }).click()
  await expect(page.getByText('Throughput').first()).toBeVisible()
})

test('alerts, network and services pages load server data', async ({ page }) => {
  await openDashboard(page)
  await page.getByRole('navigation').getByRole('link', { name: 'Network', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Network' })).toBeVisible()
  await page.getByRole('navigation').getByRole('link', { name: 'Services', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Services' })).toBeVisible()
  await page.getByRole('navigation').getByRole('link', { name: 'Alerts', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Alerts' })).toBeVisible()
})
