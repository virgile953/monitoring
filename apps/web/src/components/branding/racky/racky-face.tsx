import { RACKY_COLORS, RACKY_PATHS } from './racky-geometry'

export function RackyFace() {
  return (
    <>
      <ellipse cx="200" cy="225" rx="50" ry="33" fill={RACKY_COLORS.muzzle} stroke="none" />
      <g className="rk-cheeks" fill={RACKY_COLORS.cheek} stroke="none">
        <ellipse cx="94" cy="215" rx="16" ry="8" />
        <ellipse cx="306" cy="215" rx="16" ry="8" />
      </g>
      <path className="rk-nose" fill={RACKY_COLORS.outline} stroke="none" d={RACKY_PATHS.nose} />
      <g fill="none" strokeWidth="7">
        <path className="rk-mouth rk-smile" d={RACKY_PATHS.smile} />
        <path className="rk-mouth rk-happy-mouth" d={RACKY_PATHS.happyMouth} />
        <path className="rk-mouth rk-frown" d={RACKY_PATHS.frown} />
        <path className="rk-mouth rk-worried-mouth" d={RACKY_PATHS.worriedMouth} />
        <path className="rk-mouth rk-curious-mouth" d={RACKY_PATHS.curiousMouth} />
      </g>
    </>
  )
}
