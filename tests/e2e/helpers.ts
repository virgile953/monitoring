import type { Page } from '@playwright/test'

export async function openDashboard(page: Page) {
  await page.goto('/')
  await page.getByRole('heading', { name: 'Infrastructure overview' }).waitFor()
}
