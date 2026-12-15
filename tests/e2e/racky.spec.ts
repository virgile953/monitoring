import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

const screenshotDir = '/tmp/opencode/phase87-screenshots'
const storageState = 'tests/e2e/.auth/admin.json'

mkdirSync(screenshotDir, { recursive: true })

function overviewPayload(options: {
  total: number
  online: number
  degraded?: number
  unreachable?: number
  maintenance?: number
  disabled?: number
  pending?: number
  expectedOffline?: number
  unexpectedOffline?: number
  active?: number
  critical?: number
  warning?: number
}) {
  return {
    serverTime: Date.now(),
    counts: {
      total: options.total,
      online: options.online,
      degraded: options.degraded ?? 0,
      unreachable: options.unreachable ?? 0,
      offline: Math.max(
        0,
        options.total -
          options.online -
          (options.degraded ?? 0) -
          (options.unreachable ?? 0) -
          (options.maintenance ?? 0) -
          (options.pending ?? 0),
      ),
      maintenance: options.maintenance ?? 0,
      pending: options.pending ?? 0,
      disabled: options.disabled ?? 0,
      expectedOffline: options.expectedOffline ?? 0,
      unexpectedOffline: options.unexpectedOffline ?? 0,
    },
    incidents: {
      active: options.active ?? 0,
      critical: options.critical ?? 0,
      warning: options.warning ?? 0,
    },
    capacity: {
      onlineCpuCores: 0,
      totalCpuCores: 0,
      cpuUsagePct: null,
      onlineMemoryBytes: 0,
      totalMemoryBytes: 0,
      memoryUsedBytes: null,
      memoryUsagePct: null,
      storageTotalBytes: 0,
      storageUsedBytes: 0,
      storageUsagePct: null,
    },
    network: {
      rxBps: 0,
      txBps: 0,
      monthRxBytes: 0,
      monthTxBytes: 0,
      incompleteMachines: 0,
    },
    recentEvents: [],
    machines: [],
    incidentsList: [],
  }
}

async function mockOverview(
  page: import('@playwright/test').Page,
  payload: ReturnType<typeof overviewPayload>,
) {
  await page.route('**/api/v1/overview', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(payload),
    })
  })
}

test('login mascot follows the pointer, reacts to field focus, and covers eyes for password privacy', async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
  })
  await context.addInitScript(() => localStorage.setItem('monitoring-theme', 'dark'))
  const page = await context.newPage()
  try {
    await page.goto('/login')
    const racky = page.locator('[data-racky]').first()
    await expect(racky).toBeVisible()
    await expect(racky).toHaveAttribute('data-status', 'idle')
    await expect(racky).toHaveAttribute('data-motion', 'full')
    await expect(racky).toHaveAccessibleName('Racky the Rackonte mascot')
    const box = await racky.boundingBox()
    expect(box?.width).toBeGreaterThanOrEqual(150)
    expect(box?.height).toBeGreaterThanOrEqual(150)
    await page.screenshot({ path: `${screenshotDir}/login-idle-dark.png`, fullPage: true })

    // Pointer look is written to CSS variables without React rerenders.
    await page.mouse.move((box?.x ?? 0) + (box?.width ?? 0) * 1.6, (box?.y ?? 0) + 20)
    await expect
      .poll(async () => await racky.evaluate((node) => node.style.getPropertyValue('--rk-look-x')))
      .not.toBe('0px')
    const lookX = await racky.evaluate((node) => node.style.getPropertyValue('--rk-look-x'))
    expect(Math.abs(Number.parseFloat(lookX))).toBeLessThanOrEqual(7.01)
    await page.mouse.move(5, 5)
    await expect
      .poll(async () => await racky.evaluate((node) => node.style.getPropertyValue('--rk-look-x')))
      .toBe('0.00px')

    // Username focus gives an attentive downward gaze and pauses pointer tracking.
    await page.getByLabel('Email').focus()
    await expect(racky).toHaveAttribute('data-gaze', 'down')
    await expect(racky).toHaveAttribute('data-interaction', 'none')
    await page.screenshot({
      path: `${screenshotDir}/login-username-focus-dark.png`,
      fullPage: true,
    })

    // Password focus lifts both paws to cover the eyes.
    await page.locator('#password').focus()
    await expect(racky).toHaveAttribute('data-interaction', 'cover-eyes')
    await page.waitForTimeout(520)
    const leftTransform = await racky
      .locator('.rk-paw-left')
      .evaluate((node) => getComputedStyle(node).transform)
    expect(leftTransform).not.toBe('none')
    const eyesOpacity = await racky
      .locator('.rk-eyes')
      .evaluate((node) => getComputedStyle(node).opacity)
    expect(Number(eyesOpacity)).toBeLessThan(0.1)
    await page.screenshot({
      path: `${screenshotDir}/login-password-cover-dark.png`,
      fullPage: true,
    })

    // Showing the password keeps the privacy pose even after focus leaves the field.
    const password = page.locator('#password')
    await password.fill('a-private-passphrase')
    const toggle = page.getByRole('button', { name: 'Show input' })
    await toggle.click()
    await expect(page.locator('#password')).toHaveAttribute('type', 'text')
    await expect(racky).toHaveAttribute('data-interaction', 'cover-eyes')
    await page.getByLabel('Email').focus()
    await expect(racky).toHaveAttribute('data-interaction', 'cover-eyes')
    await page.getByRole('button', { name: 'Hide input' }).click()
    await page.getByLabel('Email').focus()
    await expect(racky).toHaveAttribute('data-interaction', 'none')

    // Rapid field changes settle into the right pose without leaving covered paws.
    await page.locator('#password').focus()
    await page.getByLabel('Email').focus()
    await page.locator('#password').focus()
    await expect(racky).toHaveAttribute('data-interaction', 'cover-eyes')
    await page.getByLabel('Email').focus()
    await expect(racky).toHaveAttribute('data-interaction', 'none')

    // A failed sign-in produces a brief failure reaction and keeps existing validation feedback.
    await page.getByLabel('Email').fill('viewer@example.com')
    await page.locator('#password').fill('incorrect-passphrase-value')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('alert')).toBeVisible()
    await expect(racky).toHaveAttribute('data-reaction', 'failure')
    await page.screenshot({ path: `${screenshotDir}/login-failure-dark.png`, fullPage: true })
  } finally {
    await context.close()
  }
})

test('login mascot respects mobile sizing, light theme, and reduced motion', async ({
  browser,
  baseURL,
}) => {
  const light = await browser.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    viewport: { width: 390, height: 844 },
  })
  await light.addInitScript(() => localStorage.setItem('monitoring-theme', 'light'))
  const lightPage = await light.newPage()
  try {
    await lightPage.goto('/login')
    const racky = lightPage.locator('[data-racky]').first()
    await expect(racky).toBeVisible()
    const box = await racky.boundingBox()
    expect(box?.width).toBeGreaterThanOrEqual(100)
    expect(box?.width).toBeLessThanOrEqual(140)
    const scrollHeight = await lightPage.evaluate(() => document.documentElement.scrollHeight)
    expect(scrollHeight).toBeLessThanOrEqual(880)
    await lightPage.screenshot({
      path: `${screenshotDir}/login-idle-mobile-light.png`,
      fullPage: true,
    })
    await lightPage.locator('#password').focus()
    await expect(racky).toHaveAttribute('data-interaction', 'cover-eyes')
    await lightPage.screenshot({
      path: `${screenshotDir}/login-password-cover-mobile-light.png`,
      fullPage: true,
    })
  } finally {
    await light.close()
  }

  const reduced = await browser.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    reducedMotion: 'reduce',
  })
  const reducedPage = await reduced.newPage()
  try {
    await reducedPage.goto('/login')
    const racky = reducedPage.locator('[data-racky]').first()
    await expect(racky).toHaveAttribute('data-motion', 'reduced')
    const animationName = await racky
      .locator('.rk-head')
      .evaluate((node) => getComputedStyle(node).animationName)
    expect(animationName).toBe('none')
    const box = (await racky.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 }
    await reducedPage.mouse.move(box.x + box.width * 2, box.y + box.height)
    await reducedPage.waitForTimeout(150)
    expect(await racky.evaluate((node) => node.style.getPropertyValue('--rk-look-x'))).toBe('0px')
    await reducedPage.locator('#password').focus()
    await expect(racky).toHaveAttribute('data-interaction', 'cover-eyes')
    const transition = await racky
      .locator('.rk-paw-left')
      .evaluate((node) => getComputedStyle(node).transitionDuration)
    expect(transition).toBe('0s')
  } finally {
    await reduced.close()
  }
})

test('sidebar mascot reflects aggregate state, collapses, and waves on keyboard activation', async ({
  browser,
  baseURL,
}) => {
  expect(existsSync(storageState) || true).toBeTruthy()
  if (!existsSync(storageState)) readFileSync(storageState)
  const context = await browser.newContext({ baseURL, storageState })
  const page = await context.newPage()
  let state = 'healthy'
  await page.route('**/api/v1/overview', async (route) => {
    const payload =
      state === 'healthy'
        ? overviewPayload({ total: 3, online: 3 })
        : state === 'incident'
          ? overviewPayload({
              total: 3,
              online: 2,
              degraded: 1,
              active: 1,
              critical: 1,
            })
          : state === 'maintenance'
            ? overviewPayload({
                total: 2,
                online: 0,
                maintenance: 2,
              })
            : overviewPayload({
                total: 2,
                online: 1,
                degraded: 1,
                active: 1,
                warning: 1,
              })
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(payload),
    })
  })
  try {
    await page.goto('/')
    const trigger = page.getByRole('button', { name: /Racky: Infrastructure healthy/ })
    await expect(trigger).toBeVisible()
    await expect(trigger.locator('[data-racky]')).toHaveAttribute('data-status', 'healthy')
    await page.screenshot({ path: `${screenshotDir}/sidebar-healthy-dark.png`, fullPage: true })

    await trigger.focus()
    await page.keyboard.press('Enter')
    await expect(trigger.locator('[data-racky]')).toHaveAttribute('data-reaction', 'wave')
    await page.waitForTimeout(300)
    const waveTransform = await trigger
      .locator('.rk-wave-paw')
      .evaluate((node) => getComputedStyle(node).transform)
    expect(waveTransform).not.toBe('none')
    await page.screenshot({
      path: `${screenshotDir}/sidebar-success-wave-dark.png`,
      fullPage: true,
    })
    await expect(trigger.locator('[data-racky]')).not.toHaveAttribute('data-reaction', 'wave', {
      timeout: 3_000,
    })

    await page.getByRole('button', { name: 'Collapse sidebar' }).click()
    await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible()
    await expect(trigger.locator('[data-racky]')).toHaveAttribute('data-variant', 'compact')
    await expect(trigger.locator('[data-racky]')).toHaveAttribute('width', '30')
    await page.screenshot({ path: `${screenshotDir}/sidebar-collapsed-dark.png`, fullPage: true })
    await page.getByRole('button', { name: 'Expand sidebar' }).click()
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible()

    state = 'incident'
    await page.reload()
    await expect(
      page.getByRole('button', { name: /Racky: Active infrastructure incident/ }),
    ).toBeVisible()
    await expect(page.locator('[data-racky]').first()).toHaveAttribute('data-status', 'incident')
    await page.screenshot({ path: `${screenshotDir}/sidebar-incident-dark.png`, fullPage: true })

    state = 'maintenance'
    await page.reload()
    await expect(
      page.getByRole('button', { name: /Racky: Infrastructure maintenance/ }),
    ).toBeVisible()
    await page.screenshot({ path: `${screenshotDir}/sidebar-maintenance-dark.png`, fullPage: true })
  } finally {
    await context.close()
  }
})

test('sidebar mascot shows empty installation state and machines empty CTA', async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ baseURL, storageState })
  const page = await context.newPage()
  await mockOverview(page, overviewPayload({ total: 0, online: 0 }))
  await page.route('**/api/v1/machines', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ machines: [] }),
    })
  })
  try {
    await page.goto('/machines')
    await expect(
      page.getByRole('button', { name: /Racky: No infrastructure configured/ }),
    ).toBeVisible()
    await expect(page.locator('[data-racky]').first()).toHaveAttribute('data-status', 'empty')
    await expect(page.getByText('No machines registered yet')).toBeVisible()
    await expect(page.getByRole('link', { name: 'Set up agent deployment' })).toBeVisible()
    await page.screenshot({ path: `${screenshotDir}/empty-installation-dark.png`, fullPage: true })
  } finally {
    await context.close()
  }
})

test('sidebar mascot enters disconnected after grace and recovers without reload', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000)
  const context = await browser.newContext({ baseURL, storageState })
  const page = await context.newPage()
  await mockOverview(page, overviewPayload({ total: 2, online: 2 }))
  let allowSocket = true
  let clientSocket: {
    close: (options?: { code?: number; reason?: string }) => Promise<void>
  } | null = null
  await page.routeWebSocket(/\/ws\/dashboard$/, (ws) => {
    if (!allowSocket) {
      void ws.close()
      return
    }
    clientSocket = ws
    ws.connectToServer()
  })
  try {
    await page.goto('/')
    await expect(page.getByRole('button', { name: /Racky: Infrastructure healthy/ })).toBeVisible()
    expect(clientSocket).not.toBeNull()
    allowSocket = false
    await clientSocket?.close()
    await expect(
      page.getByRole('button', { name: /Racky: Monitoring connection lost/ }),
      'closed live connection should show disconnected after grace',
    ).toBeVisible({ timeout: 15_000 })
    await page.screenshot({
      path: `${screenshotDir}/sidebar-disconnected-dark.png`,
      fullPage: true,
    })
    allowSocket = true
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(page.getByRole('button', { name: /Racky: Infrastructure healthy/ })).toBeVisible({
      timeout: 20_000,
    })
  } finally {
    await context.close()
  }
})

test('mascot appears in software updates, backups and reduced-motion admin shell', async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ baseURL, storageState })
  const page = await context.newPage()
  try {
    await page.goto('/settings/backups')
    await expect(page.getByRole('img', { name: /Racky/ }).first()).toBeVisible()
    await page.goto('/settings/software-updates')
    await expect(page.getByRole('img', { name: /Racky/ }).first()).toBeVisible()
    await page.goto('/settings/general')
    await expect(page.getByText('Racky mascot', { exact: true })).toBeVisible()
    await expect(
      page.getByRole('switch', { name: 'Show Racky' }).or(page.locator('#racky-visible')),
    ).toBeVisible()
    const instances = page.locator('[data-racky]')
    expect(await instances.count()).toBeGreaterThanOrEqual(2)
    const clipIds = await instances.evaluateAll((nodes) =>
      nodes.map((node) => node.querySelector('clipPath')?.id ?? ''),
    )
    expect(new Set(clipIds).size).toBe(clipIds.length)
    await page.locator('#racky-animation').click()
    await page.getByRole('option', { name: 'Static mascot' }).click()
    await page.waitForTimeout(120)
    await expect(page.locator('[data-racky]').first()).toHaveAttribute('data-motion', 'static')
    await page.screenshot({
      path: `${screenshotDir}/settings-racky-preferences.png`,
      fullPage: true,
    })
    await page.locator('#racky-visible').click()
    await expect(page.getByText('Mascot hidden')).toBeVisible()
    await page.getByRole('button', { name: /Reset mascot preferences/ }).click()
  } finally {
    await context.close()
  }
})

test('reduced-motion emulation disables sidebar animations while preserving static status', async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    baseURL,
    storageState,
    reducedMotion: 'reduce',
  })
  const page = await context.newPage()
  await mockOverview(page, overviewPayload({ total: 1, online: 1 }))
  try {
    await page.goto('/')
    const racky = page.locator('[data-racky]').first()
    await expect(racky).toHaveAttribute('data-status', 'healthy')
    await expect(racky).toHaveAttribute('data-motion', 'reduced')
    const animation = await racky
      .locator('.rk-head')
      .evaluate((node) => getComputedStyle(node).animationName)
    expect(animation).toBe('none')
    await page.screenshot({
      path: `${screenshotDir}/sidebar-healthy-reduced-motion.png`,
      fullPage: true,
    })
  } finally {
    await context.close()
  }
})

test('software updates mascot reflects checking, updating, success and failure reactions', async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ baseURL, storageState })
  const page = await context.newPage()
  const response = await page.request.get('/api/v1/software-updates/overview')
  expect(response.ok()).toBeTruthy()
  const real = (await response.json()) as Record<string, unknown> & {
    discovery: Record<string, unknown>
    cache: Record<string, unknown>
    agents: Record<string, unknown>
  }
  let mode: 'idle' | 'updating' = 'idle'
  let failCheck = false
  let delayCheck = 0
  const clone = () => ({
    ...real,
    discovery: { ...real.discovery, lastError: null, offline: false, demoMode: false },
    cache: { ...real.cache, failedArtifacts: 0 },
    agents: { ...real.agents, updateInProgress: mode === 'updating' ? 1 : 0 },
  })
  await page.route('**/api/v1/software-updates/overview', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(clone()),
    })
  })
  await page.route('**/api/v1/software-updates/check', async (route) => {
    if (delayCheck > 0) await new Promise((resolve) => setTimeout(resolve, delayCheck))
    if (failCheck) {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { code: 'check_failed', message: 'Simulated update check failure' },
        }),
      })
      return
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ result: { releases: 0 }, overview: clone() }),
    })
  })
  try {
    await page.goto('/settings/software-updates')
    const mascot = page.locator('main [data-racky]').first()
    await expect(mascot).toBeVisible()
    await expect(mascot).toHaveAttribute('data-status', 'idle')
    await page.screenshot({
      path: `${screenshotDir}/updates-mascot-idle-dark.png`,
      fullPage: true,
    })

    mode = 'updating'
    await page.reload()
    await expect(page.locator('main [data-racky]').first()).toHaveAttribute(
      'data-status',
      'updating',
    )
    await page.screenshot({
      path: `${screenshotDir}/updates-mascot-updating-dark.png`,
      fullPage: true,
    })

    mode = 'idle'
    delayCheck = 700
    await page.getByRole('button', { name: 'Check for updates' }).first().click()
    await expect(page.locator('main [data-racky]').first()).toHaveAttribute(
      'data-status',
      'checking',
    )
    await page.screenshot({
      path: `${screenshotDir}/updates-mascot-checking-dark.png`,
      fullPage: true,
    })
    await expect(page.locator('main [data-racky][data-reaction="success"]')).toBeVisible()
    await page.screenshot({
      path: `${screenshotDir}/updates-mascot-success-dark.png`,
      fullPage: true,
    })

    delayCheck = 0
    failCheck = true
    await page.getByRole('button', { name: 'Check for updates' }).first().click()
    await expect(page.locator('main [data-racky][data-reaction="failure"]')).toBeVisible()
    await page.screenshot({
      path: `${screenshotDir}/updates-mascot-failure-dark.png`,
      fullPage: true,
    })
  } finally {
    await context.close()
  }
})
