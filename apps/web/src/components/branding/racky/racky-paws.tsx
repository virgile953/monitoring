import { RACKY_COLORS } from './racky-geometry'

function ClawLines({ mirrored = false }: { mirrored?: boolean }) {
  return (
    <path
      className="rk-paw-claws"
      strokeWidth="6"
      fill="none"
      d={mirrored ? 'M314 298L316 285M294 296L296 283' : 'M86 298L84 285M106 296L104 283'}
    />
  )
}

export function RackyPaws() {
  return (
    <g className="rk-paws" fill={RACKY_COLORS.paw}>
      <g className="rk-cover-arms" fill="none">
        <g stroke={RACKY_COLORS.outline} strokeWidth="28" strokeLinecap="round">
          <path d="M78 244Q92 218 121 202" />
          <path d="M322 244Q308 218 279 202" />
        </g>
        <g stroke={RACKY_COLORS.fur} strokeWidth="16" strokeLinecap="round">
          <path d="M78 244Q92 218 121 202" />
          <path d="M322 244Q308 218 279 202" />
        </g>
      </g>
      <g className="rk-paw rk-paw-left">
        <rect
          x="58"
          y="242"
          width="72"
          height="57"
          rx="28"
          transform="rotate(-8 94 270)"
          fill={RACKY_COLORS.paw}
        />
        <ClawLines />
      </g>
      <g className="rk-paw rk-paw-right">
        <rect
          x="270"
          y="242"
          width="72"
          height="57"
          rx="28"
          transform="rotate(8 306 270)"
          fill={RACKY_COLORS.paw}
        />
        <ClawLines mirrored />
      </g>
      <g className="rk-wave-paw" fill={RACKY_COLORS.paw}>
        <rect
          x="270"
          y="242"
          width="72"
          height="57"
          rx="28"
          transform="rotate(8 306 270)"
          fill={RACKY_COLORS.paw}
        />
        <ClawLines mirrored />
      </g>
    </g>
  )
}
