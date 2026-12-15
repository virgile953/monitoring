import type { RackyMarkProps } from './racky/racky.types'
import { RACKY_COLORS, RACKY_PATHS } from './racky/racky-geometry'

/** Simplified static mark for compact/favicon contexts and hidden-mascot preference. */
export function RackonteMark({ size = 28, className = '', label }: RackyMarkProps) {
  return (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      className={className}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      <rect x="9" y="40" width="46" height="17" rx="5" fill={RACKY_COLORS.server} />
      <rect x="13" y="43" width="38" height="11" rx="3" fill={RACKY_COLORS.display} />
      <path
        d="M18 49H23L26 44L30 53L33 47H40"
        fill="none"
        stroke={RACKY_COLORS.heartbeat}
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="49" cy="48.5" r="2" fill={RACKY_COLORS.ledHealthy} />
      <path
        d={RACKY_PATHS.head}
        transform="translate(12 2) scale(0.1)"
        fill={RACKY_COLORS.fur}
        stroke={RACKY_COLORS.outline}
        strokeWidth="32"
        strokeLinejoin="round"
      />
      <path
        d={RACKY_PATHS.muzzle}
        transform="translate(12 2) scale(0.1)"
        fill={RACKY_COLORS.muzzle}
      />
      <path
        d={RACKY_PATHS.maskLeft}
        transform="translate(12 2) scale(0.1)"
        fill={RACKY_COLORS.mask}
      />
      <path
        d={RACKY_PATHS.maskRight}
        transform="translate(12 2) scale(0.1)"
        fill={RACKY_COLORS.mask}
      />
      <circle cx="23" cy="19" r="2.2" fill={RACKY_COLORS.muzzle} />
      <circle cx="40" cy="19" r="2.2" fill={RACKY_COLORS.muzzle} />
      <circle cx="22.2" cy="18.2" r="0.9" fill="#0b1427" />
      <circle cx="39.2" cy="18.2" r="0.9" fill="#0b1427" />
    </svg>
  )
}
