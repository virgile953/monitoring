import { RACKY_COLORS, RACKY_PATHS } from './racky-geometry'

export function RackyEyes() {
  return (
    <>
      <g className="rk-mask" stroke="none" fill={RACKY_COLORS.mask}>
        <path d={RACKY_PATHS.maskLeft} />
        <path d={RACKY_PATHS.maskRight} />
      </g>
      <g className="rk-brows" fill="none" stroke={RACKY_COLORS.muzzle} strokeWidth="15">
        <path className="rk-brow rk-brow-left" d={RACKY_PATHS.browLeft} />
        <path className="rk-brow rk-brow-right" d={RACKY_PATHS.browRight} />
      </g>
      <g className="rk-sleep" fill="none" stroke={RACKY_COLORS.muzzle} strokeWidth="9">
        <path className="rk-sleep-left" d={RACKY_PATHS.sleepLeft} />
        <path className="rk-sleep-right" d={RACKY_PATHS.sleepRight} />
      </g>
      <g className="rk-eyes">
        <g className="rk-eye rk-eye-left" fill="#0b1427">
          <ellipse cx="130" cy="187" rx="26" ry="31" />
          <g className="rk-pupil">
            <ellipse cx="130" cy="187" rx="16" ry="21" fill="#162a49" opacity="0.85" />
            <g fill="white">
              <circle cx="122" cy="176" r="10" />
              <circle cx="139" cy="198" r="5" />
            </g>
          </g>
        </g>
        <g className="rk-eye rk-eye-right" fill="#0b1427">
          <ellipse cx="270" cy="187" rx="26" ry="31" />
          <g className="rk-pupil">
            <ellipse cx="270" cy="187" rx="16" ry="21" fill="#162a49" opacity="0.85" />
            <g fill="white">
              <circle cx="262" cy="176" r="10" />
              <circle cx="279" cy="198" r="5" />
            </g>
          </g>
        </g>
      </g>
      <g className="rk-happy-eyes" fill="none" stroke={RACKY_COLORS.muzzle} strokeWidth="10">
        <path d="M108 190Q130 166 152 190" />
        <path d="M248 190Q270 166 292 190" />
      </g>
    </>
  )
}
