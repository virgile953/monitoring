import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { createElement } from '../apps/web/node_modules/react/index.js'
import { renderToStaticMarkup } from '../apps/web/node_modules/react-dom/server.js'
import { RackonteMark } from '../apps/web/src/components/branding/rackonte-mark'
import { Racky } from '../apps/web/src/components/branding/racky/racky'
import type { RackyStatus } from '../apps/web/src/components/branding/racky/racky.types'
import {
  animationDelayForSeed,
  computePointerLook,
  isReactionInterruptedByStatus,
  pointerCssValues,
  RACKY_MAX_HEAD_TILT_DEG,
  RACKY_MAX_LOOK_X,
  RACKY_MAX_LOOK_Y,
  resolveRackyMotionMode,
  shouldAcceptReaction,
  shouldTriggerRecovery,
} from '../apps/web/src/components/branding/racky/racky-motion'
import {
  DEFAULT_RACKY_PREFERENCES,
  readRackyPreferences,
  resetRackyPreferences,
  resolveEffectiveRackyAnimation,
  updateRackyPreferences,
  writeRackyPreferences,
} from '../apps/web/src/components/branding/racky/racky-preferences'
import {
  type RackyHealthSnapshot,
  resolveRackyStatus,
} from '../apps/web/src/components/branding/racky/racky-status'

const healthy: RackyHealthSnapshot = {
  total: 3,
  online: 3,
  degraded: 0,
  unreachable: 0,
  maintenance: 0,
  disabled: 0,
  pending: 0,
  expectedOffline: 0,
  unexpectedOffline: 0,
  activeIncidents: 0,
  criticalIncidents: 0,
  warningIncidents: 0,
}

function status(overrides: Partial<Parameters<typeof resolveRackyStatus>[0]> = {}): RackyStatus {
  return resolveRackyStatus({
    connection: 'connected',
    hasData: true,
    snapshot: healthy,
    ...overrides,
  })
}

function memoryStorage(initial: Record<string, string> = {}): {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
} {
  const data = new Map(Object.entries(initial))
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value)
    },
  }
}

describe('racky status resolver', () => {
  test('resolves every persistent state using authoritative summaries', () => {
    expect(status()).toBe('healthy')
    expect(status({ snapshot: { ...healthy, total: 0, online: 0 } })).toBe('empty')
    expect(status({ loading: true, hasData: false, snapshot: undefined })).toBe('checking')
    expect(status({ connection: 'disconnected' })).toBe('disconnected')
    expect(
      status({
        snapshot: { ...healthy, online: 2, criticalIncidents: 1, activeIncidents: 1 },
      }),
    ).toBe('incident')
    expect(
      status({
        snapshot: { ...healthy, warningIncidents: 1, activeIncidents: 1 },
      }),
    ).toBe('degraded')
    expect(status({ snapshot: { ...healthy, online: 2, degraded: 1 } })).toBe('degraded')
    expect(status({ snapshot: { ...healthy, online: 2, unreachable: 1 } })).toBe('degraded')
    expect(status({ snapshot: { ...healthy, online: 2, unexpectedOffline: 1 } })).toBe('degraded')
    expect(
      status({
        snapshot: { ...healthy, total: 2, online: 0, maintenance: 2 },
      }),
    ).toBe('maintenance')
    expect(status({ updating: true })).toBe('updating')
    expect(status({ checking: true })).toBe('checking')
    expect(status({ connection: 'connecting', hasData: true })).toBe('healthy')
    expect(status({ snapshot: { ...healthy, online: 0, expectedOffline: 3 } })).toBe('idle')
  })

  test('critical incident wins over warning, recovery, updating and maintenance', () => {
    const incidentSnapshot: RackyHealthSnapshot = {
      ...healthy,
      total: 2,
      online: 0,
      maintenance: 2,
      degraded: 1,
      criticalIncidents: 1,
      warningIncidents: 1,
      activeIncidents: 2,
    }
    expect(status({ snapshot: incidentSnapshot, updating: true, checking: true })).toBe('incident')
  })

  test('expected offline machines and a single maintenance machine do not trigger alarm or sleep', () => {
    expect(
      status({
        snapshot: { ...healthy, total: 4, online: 3, expectedOffline: 1 },
      }),
    ).toBe('healthy')
    expect(
      status({
        snapshot: { ...healthy, total: 4, online: 3, maintenance: 1 },
      }),
    ).toBe('healthy')
    expect(
      status({
        snapshot: {
          ...healthy,
          total: 3,
          online: 2,
          maintenance: 1,
          disabled: 0,
          pending: 0,
        },
      }),
    ).toBe('healthy')
  })

  test('maintenance can include expected offline or disabled machines when all active machines are parked', () => {
    expect(
      status({
        snapshot: {
          ...healthy,
          total: 3,
          online: 0,
          maintenance: 2,
          expectedOffline: 1,
          disabled: 0,
        },
      }),
    ).toBe('maintenance')
    expect(
      status({
        snapshot: {
          ...healthy,
          total: 3,
          online: 0,
          maintenance: 1,
          disabled: 2,
        },
      }),
    ).toBe('maintenance')
  })

  test('stale, missing and failed data never report healthy', () => {
    expect(status({ stale: true })).toBe('idle')
    expect(status({ hasData: false, snapshot: undefined })).toBe('idle')
    expect(status({ hasData: false, snapshot: undefined, error: true })).toBe('disconnected')
    expect(status({ hasData: false, snapshot: undefined, connection: 'connecting' })).toBe(
      'checking',
    )
    expect(status({ connection: 'disconnected', stale: true })).toBe('disconnected')
  })
})

describe('racky motion helpers and preferences', () => {
  test('motion preferences resolve with system reduced-motion precedence', () => {
    expect(resolveRackyMotionMode({ animated: true, preference: 'full' })).toBe('full')
    expect(
      resolveRackyMotionMode({
        animated: true,
        preference: 'full',
        systemReducedMotion: true,
      }),
    ).toBe('reduced')
    expect(resolveRackyMotionMode({ animated: true, preference: 'reduced' })).toBe('reduced')
    expect(resolveRackyMotionMode({ animated: true, preference: 'static' })).toBe('static')
    expect(resolveRackyMotionMode({ animated: false, preference: 'full' })).toBe('static')
    expect(resolveRackyMotionMode({ animated: true, preference: 'full', hidden: true })).toBe(
      'static',
    )
  })

  test('effective animation preference respects reduced motion but keeps explicit static', () => {
    expect(resolveEffectiveRackyAnimation('full', false)).toBe('full')
    expect(resolveEffectiveRackyAnimation('full', true)).toBe('reduced')
    expect(resolveEffectiveRackyAnimation('reduced', false)).toBe('reduced')
    expect(resolveEffectiveRackyAnimation('static', false)).toBe('static')
    expect(resolveEffectiveRackyAnimation('static', true)).toBe('static')
  })

  test('pointer look is normalized, clamped and written as bounded CSS values', () => {
    const rect = { left: 100, top: 50, width: 200, height: 200 }
    expect(computePointerLook(200, 150, rect)).toEqual({ x: 0, y: 0 })
    const topRight = computePointerLook(1000, -500, rect)
    expect(topRight).toEqual({ x: 1, y: -1 })
    const css = pointerCssValues(topRight)
    expect(Math.abs(Number.parseFloat(css.lookX))).toBeLessThanOrEqual(RACKY_MAX_LOOK_X)
    expect(Math.abs(Number.parseFloat(css.lookY))).toBeLessThanOrEqual(RACKY_MAX_LOOK_Y)
    expect(Math.abs(Number.parseFloat(css.headTilt))).toBeLessThanOrEqual(RACKY_MAX_HEAD_TILT_DEG)
    expect(computePointerLook(200, 150, { left: 0, top: 0, width: 0, height: 0 })).toEqual({
      x: 0,
      y: 0,
    })
  })

  test('reactions use priority replacement and stable deterministic delays', () => {
    expect(shouldAcceptReaction(null, 'wave')).toBe(true)
    expect(shouldAcceptReaction('wave', 'success')).toBe(true)
    expect(shouldAcceptReaction('failure', 'wave')).toBe(false)
    expect(shouldAcceptReaction('failure', 'failure')).toBe(true)
    expect(isReactionInterruptedByStatus('success', 'incident')).toBe(true)
    expect(isReactionInterruptedByStatus('failure', 'incident')).toBe(false)
    expect(isReactionInterruptedByStatus('wave', 'healthy')).toBe(false)
    expect(shouldTriggerRecovery('incident', 'healthy')).toBe(true)
    expect(shouldTriggerRecovery('degraded', 'healthy')).toBe(true)
    expect(shouldTriggerRecovery('disconnected', 'healthy')).toBe(false)
    expect(shouldTriggerRecovery('healthy', 'healthy')).toBe(false)
    expect(shouldTriggerRecovery('incident', 'degraded')).toBe(false)
    expect(animationDelayForSeed('instance-a', 4.5)).toBe(animationDelayForSeed('instance-a', 4.5))
    expect(animationDelayForSeed('instance-a', 4.5)).not.toBe(
      animationDelayForSeed('instance-b', 4.5),
    )
  })

  test('local preferences persist, fall back safely and reset', () => {
    const storage = memoryStorage()
    expect(readRackyPreferences(storage as unknown as Storage)).toEqual(DEFAULT_RACKY_PREFERENCES)
    const updated = updateRackyPreferences(
      { animation: 'static', visible: false },
      storage as unknown as Storage,
    )
    expect(updated).toEqual({ animation: 'static', visible: false })
    expect(readRackyPreferences(storage as unknown as Storage)).toEqual(updated)
    expect(
      writeRackyPreferences(
        { animation: 'nonsense' as never, visible: true },
        storage as unknown as Storage,
      ),
    ).toEqual({ animation: 'full', visible: true })
    resetRackyPreferences(storage as unknown as Storage)
    expect(readRackyPreferences(storage as unknown as Storage)).toEqual(DEFAULT_RACKY_PREFERENCES)
    expect(
      readRackyPreferences(
        memoryStorage({ 'rackonte-racky-preferences': '{invalid' }) as unknown as Storage,
      ),
    ).toEqual(DEFAULT_RACKY_PREFERENCES)
  })
})

describe('racky component markup', () => {
  test('renders default decorative SVG with stable dimensions', () => {
    const html = renderToStaticMarkup(createElement(Racky))
    expect(html).toContain('viewBox="0 0 400 400"')
    expect(html).toContain('width="48"')
    expect(html).toContain('height="48"')
    expect(html).toContain('aria-hidden="true"')
    expect(html).toContain('data-status="idle"')
    expect(html).toContain('data-motion="full"')
    expect(html).not.toContain('role="img"')
  })

  test('supports sizes, labels, compact variants, statuses and static/reduced rendering', () => {
    const labeled = renderToStaticMarkup(
      createElement(Racky, {
        status: 'incident',
        size: 160,
        label: 'Incident mascot',
        variant: 'compact',
      }),
    )
    expect(labeled).toContain('width="160"')
    expect(labeled).toContain('aria-label="Incident mascot"')
    expect(labeled).toContain('role="img"')
    expect(labeled).toContain('data-status="incident"')
    expect(labeled).toContain('racky--compact')
    for (const state of [
      'healthy',
      'checking',
      'degraded',
      'maintenance',
      'disconnected',
      'updating',
      'empty',
    ] as const) {
      const markup = renderToStaticMarkup(createElement(Racky, { status: state }))
      expect(markup).toContain(`data-status="${state}"`)
    }
    const staticMarkup = renderToStaticMarkup(
      createElement(Racky, { animated: false, status: 'healthy' }),
    )
    expect(staticMarkup).toContain('data-motion="static"')
    const reduced = renderToStaticMarkup(
      createElement(Racky, { motionPreference: 'reduced', status: 'healthy' }),
    )
    expect(reduced).toContain('data-motion="reduced"')
    const covered = renderToStaticMarkup(createElement(Racky, { interaction: 'cover-eyes' }))
    expect(covered).toContain('data-interaction="cover-eyes"')
  })

  test('multiple instances get unique SVG clipPath identifiers', () => {
    const html = renderToStaticMarkup(
      createElement(
        'div',
        null,
        createElement(Racky, { label: 'First' }),
        createElement(Racky, { label: 'Second' }),
      ),
    )
    const ids = [...html.matchAll(/id="([^"]+)"/g)].map((match) => match[1])
    expect(ids.length).toBe(2)
    expect(ids[0]).toBeTruthy()
    expect(ids[1]).toBeTruthy()
    expect(ids[0]).not.toBe(ids[1])
  })

  test('static mark exposes accessible label only when meaningful', () => {
    const decorative = renderToStaticMarkup(createElement(RackonteMark))
    expect(decorative).toContain('aria-hidden="true"')
    expect(decorative).not.toContain('role="img"')
    const labeled = renderToStaticMarkup(createElement(RackonteMark, { label: 'Rackonte' }))
    expect(labeled).toContain('role="img"')
    expect(labeled).toContain('aria-label="Rackonte"')
  })
})

describe('rackonte branding assets', () => {
  test('derived assets exist, are linked and are regenerated from canonical geometry', () => {
    const root = process.cwd()
    const assets = [
      'apps/web/public/favicon.svg',
      'apps/web/public/favicon-32x32.png',
      'apps/web/public/apple-touch-icon.png',
      'apps/web/public/brand/racky.svg',
      'apps/web/public/brand/racky-compact.svg',
      'apps/web/public/brand/racky-mark.svg',
      'apps/web/public/brand/racky-mark-badge.svg',
      'apps/web/public/brand/racky-icon-192.png',
      'apps/web/public/brand/racky-icon-512.png',
      'docs/assets/racky.svg',
      'docs/assets/racky-light.svg',
      'docs/assets/racky-dark.svg',
    ]
    for (const relative of assets) {
      const full = path.join(root, relative)
      expect(existsSync(full), relative).toBe(true)
      expect(statSync(full).size, relative).toBeGreaterThan(100)
    }
    const full = readFileSync(path.join(root, 'apps/web/public/brand/racky.svg'), 'utf8')
    const compact = readFileSync(path.join(root, 'apps/web/public/brand/racky-compact.svg'), 'utf8')
    const mark = readFileSync(path.join(root, 'apps/web/public/brand/racky-mark.svg'), 'utf8')
    expect(full).not.toBe(compact)
    expect(full).toContain('viewBox="0 0 400 400"')
    expect(compact).toContain('viewBox="0 0 400 400"')
    expect(mark).toContain('viewBox="0 0 64 64"')
    const html = readFileSync(path.join(root, 'apps/web/index.html'), 'utf8')
    expect(html).toContain('/favicon.svg')
    expect(html).toContain('/favicon-32x32.png')
    expect(html).toContain('/apple-touch-icon.png')
  })
})
