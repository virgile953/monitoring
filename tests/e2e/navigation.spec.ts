import { expect, test } from '@playwright/test'
import { openDashboard } from './helpers'

test('repeated navigation keeps one websocket and bounded requests', async ({ page }) => {
  const sockets: unknown[] = []
  const apiRequests: string[] = []
  const pageErrors: string[] = []
  const serverErrors: string[] = []
  page.on('websocket', (socket) => sockets.push(socket))
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname.startsWith('/api/v1/')) apiRequests.push(url.pathname)
  })
  page.on('response', (response) => {
    const url = new URL(response.url())
    if (url.pathname.startsWith('/api/v1/') && response.status() >= 500) {
      serverErrors.push(`${response.status()} ${url.pathname}`)
    }
  })
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await page.addInitScript(() => {
    ;(window as unknown as { __unhandled: string[] }).__unhandled = []
    window.addEventListener('unhandledrejection', (event) => {
      ;(window as unknown as { __unhandled: string[] }).__unhandled.push(String(event.reason))
    })
  })

  await openDashboard(page)
  const startNodes = await page.evaluate(() => document.querySelectorAll('*').length)

  for (let cycle = 0; cycle < 3; cycle += 1) {
    const nav = page.getByRole('navigation')
    await nav.getByRole('link', { name: 'Machines', exact: true }).click()
    await page.getByRole('heading', { name: 'Machines' }).waitFor()
    await page
      .getByRole('link', { name: /SIM-OVH-Production/ })
      .first()
      .click()
    await page.getByRole('heading', { name: /SIM-OVH-Production/ }).waitFor()
    await page.getByRole('tab', { name: 'Storage' }).click()
    await page.getByRole('tab', { name: 'Overview' }).click()
    await nav.getByRole('link', { name: 'Network', exact: true }).click()
    await page.getByRole('heading', { name: 'Network' }).waitFor()
    await nav.getByRole('link', { name: 'Agent deployments', exact: true }).click()
    await page.getByRole('heading', { name: 'Agent deployments' }).waitFor()
    await nav.getByRole('link', { name: 'Speedtests', exact: true }).click()
    await page.getByRole('heading', { name: 'Speedtest settings' }).waitFor()
    await nav.getByRole('link', { name: 'Overview', exact: true }).click()
    await page.getByRole('heading', { name: 'Infrastructure overview' }).waitFor()
  }

  const endNodes = await page.evaluate(() => document.querySelectorAll('*').length)
  const unhandled = await page.evaluate(
    () => (window as unknown as { __unhandled?: string[] }).__unhandled ?? [],
  )
  expect(sockets).toHaveLength(1)
  expect(pageErrors).toEqual([])
  expect(serverErrors).toEqual([])
  expect(unhandled).toEqual([])
  expect(endNodes).toBeLessThan(startNodes * 1.5)
  expect(apiRequests.filter((path) => path === '/api/v1/machines').length).toBeLessThan(20)
})
