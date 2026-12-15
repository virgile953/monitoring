import { RackonteMark } from './rackonte-mark'
import { Racky } from './racky/racky'
import type { RackyProps } from './racky/racky.types'
import { resolveEffectiveRackyAnimation } from './racky/racky-preferences'
import { usePrefersReducedMotion, useRackyPreferences } from './racky/use-racky-preferences'

export type RackyBrandProps = Omit<RackyProps, 'motionPreference'> & {
  /** Render the static mark instead of the mascot when the local preference hides Racky. */
  respectVisibility?: boolean
}

/**
 * Application-aware mascot slot: reads local animation/hide preferences and
 * delegates presentation to the data-independent Racky SVG component.
 */
export function RackyBrand({
  size = 48,
  interaction = 'none',
  variant = 'full',
  respectVisibility = true,
  ...props
}: RackyBrandProps) {
  const { preferences } = useRackyPreferences()
  const reducedMotion = usePrefersReducedMotion()
  const motionPreference = resolveEffectiveRackyAnimation(preferences.animation, reducedMotion)
  if (respectVisibility && !preferences.visible) {
    return <RackonteMark size={size} label={props.label} className={props.className} />
  }
  return (
    <Racky
      {...props}
      size={size}
      interaction={interaction}
      variant={variant}
      motionPreference={motionPreference}
    />
  )
}
