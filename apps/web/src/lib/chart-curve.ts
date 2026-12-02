import { d3Curve } from '@tanstack/charts/d3/shape'
import { curveBasis, curveMonotoneX } from 'd3-shape'

export type SmoothingStrength = 'light' | 'strong'

/**
 * Curves only affect the rendered path. Sample values and tooltips remain raw.
 * Light follows the points monotonically; strong is a smoother spline.
 */
export function chartCurveFor(strength: SmoothingStrength) {
  return d3Curve(strength === 'strong' ? curveBasis : curveMonotoneX)
}
