import type {
  RackyMotionMode,
  RackyMotionPreference,
  RackyReaction,
  RackyStatus,
} from './racky.types'

export const RACKY_DEFAULT_SIZE = 48
export const RACKY_MAX_LOOK_X = 7
export const RACKY_MAX_LOOK_Y = 5
export const RACKY_MAX_HEAD_TILT_DEG = 3.5

export const RACKY_REACTION_DURATION_MS: Record<RackyReaction, number> = {
  wave: 1250,
  success: 1100,
  failure: 900,
  recovery: 1250,
}

export const RACKY_REACTION_PRIORITY: Record<RackyReaction, number> = {
  wave: 1,
  success: 2,
  recovery: 3,
  failure: 4,
}

export const RACKY_STATUS_LABELS: Record<RackyStatus, string> = {
  idle: 'Waiting for infrastructure data',
  healthy: 'Infrastructure healthy',
  checking: 'Checking infrastructure',
  degraded: 'Infrastructure degraded',
  incident: 'Active infrastructure incident',
  maintenance: 'Infrastructure maintenance',
  disconnected: 'Monitoring connection lost',
  updating: 'Software update in progress',
  empty: 'No infrastructure configured',
}

export function resolveRackyMotionMode(input: {
  animated: boolean
  preference?: RackyMotionPreference
  systemReducedMotion?: boolean
  hidden?: boolean
}): RackyMotionMode {
  if (!input.animated || input.hidden) return 'static'
  if (input.preference === 'static') return 'static'
  if (input.preference === 'reduced' || input.systemReducedMotion) return 'reduced'
  return 'full'
}

export function canRunRackyMotion(mode: RackyMotionMode): boolean {
  return mode === 'full'
}

export function shouldAcceptReaction(current: RackyReaction | null, next: RackyReaction): boolean {
  if (!current) return true
  return RACKY_REACTION_PRIORITY[next] >= RACKY_REACTION_PRIORITY[current]
}

export function isReactionInterruptedByStatus(
  reaction: RackyReaction,
  status: RackyStatus,
): boolean {
  if (status === 'incident' || status === 'disconnected') {
    return reaction === 'wave' || reaction === 'success' || reaction === 'recovery'
  }
  return false
}

export interface PointerLook {
  x: number
  y: number
}

/** Normalize pointer position around an element rectangle into [-1, 1]. */
export function computePointerLook(
  clientX: number,
  clientY: number,
  rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
): PointerLook {
  if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 }
  const centerX = rect.left + rect.width / 2
  const centerY = rect.top + rect.height / 2
  const radiusX = Math.max(rect.width / 2, 1)
  const radiusY = Math.max(rect.height / 2, 1)
  const x = Math.max(-1, Math.min(1, (clientX - centerX) / radiusX))
  const y = Math.max(-1, Math.min(1, (clientY - centerY) / radiusY))
  return { x, y }
}

export function pointerCssValues(look: PointerLook): {
  lookX: string
  lookY: string
  headTilt: string
} {
  return {
    lookX: `${(look.x * RACKY_MAX_LOOK_X).toFixed(2)}px`,
    lookY: `${(look.y * RACKY_MAX_LOOK_Y).toFixed(2)}px`,
    headTilt: `${(look.x * RACKY_MAX_HEAD_TILT_DEG).toFixed(2)}deg`,
  }
}

/** Stable, non-synchronized CSS delay for a string seed/id. */
export function animationDelayForSeed(seed: string, rangeSeconds: number): string {
  let hash = 0
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0
  }
  const seconds = (hash % Math.max(1, Math.round(rangeSeconds * 100))) / 100
  return `-${seconds.toFixed(2)}s`
}

/** Recovery is only celebrated when actionable alarm state resolves without a disconnect. */
export function shouldTriggerRecovery(previous: RackyStatus, next: RackyStatus): boolean {
  return (previous === 'incident' || previous === 'degraded') && next === 'healthy'
}
