import { mkdirSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { openDashboard } from './helpers'

const output = process.env.VISUAL_OUTPUT ?? '/tmp/opencode/monitoring-visual'
const viewports = [
  { width: 1440, height: 900, name: '1440x900' },
  { width: 1280, height: 720, name: '1280x720' },
  { width: 768, height: 1024, name: '768x1024' },
  { width: 390, height: 844, name: '390x844' },
]

test.skip(!process.env.VISUAL_VERIFY, 'set VISUAL_VERIFY=1 to capture visual evidence')

test('capture deterministic screenshots across viewports and themes', async ({ page, browser }) => {
  test.setTimeout(600_000)
  mkdirSync(output, { recursive: true })
  for (const viewport of viewports) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height })
    for (const theme of ['light', 'dark'] as const) {
      await page.addInitScript((value) => localStorage.setItem('monitoring-theme', value), theme)
      await page.goto('/')
      await page.reload()
      await openDashboard(page)
      await page.screenshot({
        path: `${output}/${viewport.name}-${theme}-overview.png`,
        fullPage: true,
      })
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
      ).toBe(true)

      const nav = page.getByRole('navigation')
      if (viewport.width < 768) {
        await page.getByRole('button', { name: 'Open navigation' }).click()
      }
      await nav.getByRole('link', { name: 'Machines', exact: true }).click()
      if (viewport.width < 768) {
        await page.getByRole('button', { name: 'Close sidebar' }).click()
      }
      await page
        .getByRole('link', { name: /SIM-OVH-Production/ })
        .first()
        .click()
      await page.getByRole('heading', { name: /SIM-OVH-Production/ }).waitFor()
      await page.screenshot({
        path: `${output}/${viewport.name}-${theme}-machine.png`,
        fullPage: true,
      })
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
      ).toBe(true)

      if (viewport.width < 768) await page.getByRole('button', { name: 'Open navigation' }).click()
      await nav.getByRole('link', { name: 'Speedtests', exact: true }).click()
      if (viewport.width < 768) {
        await page.getByRole('button', { name: 'Close sidebar' }).click()
      }
      await page.getByRole('heading', { name: 'Speedtest settings' }).waitFor()
      await page.screenshot({
        path: `${output}/${viewport.name}-${theme}-speedtest-settings.png`,
        fullPage: true,
      })

      if (viewport.width < 768) await page.getByRole('button', { name: 'Open navigation' }).click()
      await nav.getByRole('link', { name: 'Agent deployments', exact: true }).click()
      if (viewport.width < 768) {
        await page.getByRole('button', { name: 'Close sidebar' }).click()
      }
      await page.getByRole('heading', { name: 'Agent deployments' }).waitFor()
      await page.getByRole('tab', { name: 'SSH provisioning' }).click()
      await page.screenshot({
        path: `${output}/${viewport.name}-${theme}-deployments.png`,
        fullPage: true,
      })

      const login = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        storageState: { cookies: [], origins: [] },
      })
      const loginPage = await login.newPage()
      await loginPage.addInitScript(
        (value) => localStorage.setItem('monitoring-theme', value),
        theme,
      )
      await loginPage.goto('/login')
      await loginPage.getByText('Sign in', { exact: true }).first().waitFor()
      await loginPage.screenshot({
        path: `${output}/${viewport.name}-${theme}-login.png`,
        fullPage: true,
      })
      await login.close()
    }
  }
})
