import { d3Curve } from '@tanstack/charts/d3/shape'
import { curveCatmullRom, curveMonotoneX } from 'd3-shape'

export type SmoothingStrength = 'light' | 'strong'

/**
 * Curves only affect the rendered path. Sample values and tooltips remain raw.
 * Both variants interpolate through every sample: light uses a monotone curve,
 * strong uses Catmull-Rom. Do not substitute an approximating B-spline such as
 * curveBasis here; charts with visible sample dots would detach the line from
 * the markers.
 */
export function chartCurveFor(strength: SmoothingStrength) {
  return d3Curve(strength === 'strong' ? curveCatmullRom : curveMonotoneX)
}
