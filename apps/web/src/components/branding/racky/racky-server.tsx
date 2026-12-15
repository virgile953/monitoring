import { RACKY_COLORS, RACKY_PATHS } from './racky-geometry'

export function RackyServer({ displayClipId }: { displayClipId: string }) {
  return (
    <g className="rk-server">
      <defs>
        <clipPath id={displayClipId}>
          <rect x="65" y="277" width="270" height="82" rx="15" />
        </clipPath>
      </defs>
      <rect x="51" y="264" width="298" height="110" rx="23" fill={RACKY_COLORS.server} />
      <rect
        className="rk-display"
        x="65"
        y="277"
        width="270"
        height="82"
        rx="15"
        fill={RACKY_COLORS.display}
        stroke="none"
      />
      <g clipPath={`url(#${displayClipId})`}>
        <path
          className="rk-wave"
          d={RACKY_PATHS.heartbeat}
          stroke={RACKY_COLORS.heartbeat}
          strokeWidth="10"
          fill="none"
        />
        <path
          className="rk-wave-glow"
          d={RACKY_PATHS.heartbeat}
          stroke={RACKY_COLORS.heartbeat}
          strokeWidth="17"
          fill="none"
          opacity="0"
        />
        <path
          className="rk-glint"
          pathLength="100"
          d={RACKY_PATHS.heartbeat}
          stroke="white"
          strokeWidth="10"
          fill="none"
        />
        <g className="rk-dots" fill="#95cbff" stroke="none">
          <circle className="rk-dot rk-dot-1" cx="164" cy="322" r="12" />
          <circle className="rk-dot rk-dot-2" cx="200" cy="322" r="12" />
          <circle className="rk-dot rk-dot-3" cx="236" cy="322" r="12" />
        </g>
        <path
          className="rk-pause"
          stroke={RACKY_COLORS.ledMaintenance}
          strokeWidth="10"
          d="M187 305V337M213 305V337"
        />
        <path
          className="rk-alert"
          stroke={RACKY_COLORS.ledIncident}
          strokeWidth="10"
          d="M200 298V324M200 341v1"
        />
        <g className="rk-check" fill="none" stroke={RACKY_COLORS.ledHealthy} strokeWidth="12">
          <path d="M172 326L193 344L232 301" />
        </g>
        <g className="rk-cross" fill="none" stroke={RACKY_COLORS.ledIncident} strokeWidth="12">
          <path d="M174 302L228 345M228 302L174 345" />
        </g>
        <g
          className="rk-disconnected-mark"
          fill="none"
          stroke={RACKY_COLORS.ledGrey}
          strokeWidth="9"
        >
          <circle cx="200" cy="321" r="20" />
          <path d="M185 306L215 336" />
        </g>
        <g
          className="rk-progress"
          fill="none"
          stroke={RACKY_COLORS.heartbeat}
          strokeWidth="8"
          strokeLinecap="round"
        >
          <path d="M142 321H182" opacity="0.35" />
          <path className="rk-progress-bar" d="M142 321H252" pathLength="100" />
        </g>
        <path
          className="rk-empty-mark"
          fill="none"
          stroke="#95cbff"
          strokeWidth="9"
          d="M188 304Q200 294 212 304Q218 311 200 327V335M200 346v1"
        />
        <path
          className="rk-display-activity"
          fill="none"
          stroke={RACKY_COLORS.heartbeat}
          strokeWidth="8"
          d="M132 338H158M242 304H264"
        />
      </g>
      <g className="rk-server-detail" stroke="none">
        <circle className="rk-led" cx="302" cy="329" r="9" />
        <circle className="rk-led-glow" cx="302" cy="329" r="15" fill="none" strokeWidth="4" />
      </g>
      <path
        className="rk-server-vent"
        d="M92 321V337M108 321V337"
        stroke={RACKY_COLORS.serverDetail}
        strokeWidth="7"
      />
    </g>
  )
}
