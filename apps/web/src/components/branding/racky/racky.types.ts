import type { MouseEventHandler, ReactNode } from 'react'

export const RACKY_STATUSES = [
  'idle',
  'healthy',
  'checking',
  'degraded',
  'incident',
  'maintenance',
  'disconnected',
  'updating',
  'empty',
] as const

export type RackyStatus = (typeof RACKY_STATUSES)[number]

export const RACKY_REACTIONS = ['wave', 'success', 'failure', 'recovery'] as const
export type RackyReaction = (typeof RACKY_REACTIONS)[number]

export type RackyInteraction = 'none' | 'follow-pointer' | 'cover-eyes'
export type RackyVariant = 'full' | 'compact'
export type RackyGaze = 'center' | 'left' | 'right' | 'down' | 'server'
export type RackyMotionPreference = 'full' | 'reduced' | 'static'
export type RackyMotionMode = RackyMotionPreference

export interface RackyProps {
  /** Rendered width and height in CSS pixels. The SVG remains scalable. */
  size?: number
  className?: string
  status?: RackyStatus
  interaction?: RackyInteraction
  variant?: RackyVariant
  /** Set false to render the persistent expression without motion. */
  animated?: boolean
  /** Accessible name. Omit for decorative instances to get aria-hidden. */
  label?: string
  /** One-shot reaction. Pair with reactionKey to deduplicate repeated renders. */
  reaction?: RackyReaction | null
  reactionKey?: string | number
  onReactionComplete?: (reaction: RackyReaction) => void
  /** Optional attention direction used by form focus states. */
  gaze?: RackyGaze
  /** Overrides the system/user animation preference. */
  motionPreference?: RackyMotionPreference
  onClick?: MouseEventHandler<SVGSVGElement>
}

export interface RackyMarkProps {
  size?: number
  className?: string
  label?: string
  children?: ReactNode
}
