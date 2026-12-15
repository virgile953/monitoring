import { type CSSProperties, useId } from 'react'
import type { RackyProps } from './racky.types'
import { RackyAccessories } from './racky-accessories'
import { RackyEyes } from './racky-eyes'
import { RackyFace } from './racky-face'
import { RACKY_COLORS, RACKY_PATHS } from './racky-geometry'
import { animationDelayForSeed } from './racky-motion'
import { RackyPaws } from './racky-paws'
import { RackyServer } from './racky-server'
import { useRackyMotion } from './use-racky-motion'

export function Racky({
  size = 48,
  className = '',
  status = 'idle',
  interaction = 'none',
  variant = 'full',
  animated = true,
  label,
  reaction = null,
  reactionKey,
  onReactionComplete,
  gaze = 'center',
  motionPreference = 'full',
  onClick,
}: RackyProps) {
  const reactId = useId().replaceAll(':', '')
  const displayClipId = `rk-display-${reactId}`
  const { motion, activeReaction, paused, svgRef } = useRackyMotion({
    status,
    interaction,
    animated,
    motionPreference,
    reaction,
    reactionKey,
    onReactionComplete,
  })
  const style = {
    '--rk-blink-delay': animationDelayForSeed(`${reactId}-blink`, 4.5),
    '--rk-ear-delay': animationDelayForSeed(`${reactId}-ear`, 12),
    '--rk-head-delay': animationDelayForSeed(`${reactId}-head`, 2),
  } as CSSProperties
  const classes = ['racky', `racky--${variant}`, className].filter(Boolean).join(' ')
  return (
    <svg
      ref={svgRef}
      viewBox="0 0 400 400"
      width={size}
      height={size}
      className={classes}
      data-racky=""
      data-status={status}
      data-interaction={interaction}
      data-variant={variant}
      data-motion={motion}
      data-reaction={activeReaction ?? undefined}
      data-paused={paused ? 'true' : undefined}
      data-gaze={gaze}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
      style={style}
      onClick={onClick}
    >
      <g
        stroke={RACKY_COLORS.outline}
        strokeWidth="10"
        strokeLinejoin="round"
        strokeLinecap="round"
        fill={RACKY_COLORS.fur}
      >
        <g className="rk-head">
          <g className="rk-ear rk-ear-left">
            <path d={RACKY_PATHS.earLeft} />
            <path
              className="rk-ear-inner"
              fill={RACKY_COLORS.furDark}
              stroke="none"
              d={RACKY_PATHS.earInnerLeft}
            />
          </g>
          <g className="rk-ear rk-ear-right">
            <path d={RACKY_PATHS.earRight} />
            <path
              className="rk-ear-inner"
              fill={RACKY_COLORS.furDark}
              stroke="none"
              d={RACKY_PATHS.earInnerRight}
            />
          </g>
          <path className="rk-skull" d={RACKY_PATHS.head} />
          <path
            className="rk-muzzle-fur"
            fill={RACKY_COLORS.muzzle}
            stroke="none"
            d={RACKY_PATHS.muzzle}
          />
          <RackyEyes />
          <RackyFace />
        </g>
        <RackyServer displayClipId={displayClipId} />
        <RackyPaws />
        <RackyAccessories />
      </g>
    </svg>
  )
}

export default Racky
