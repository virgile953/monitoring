import { RACKY_COLORS } from './racky-geometry'

export function RackyAccessories() {
  return (
    <g className="rk-accessories" fill="none">
      <g className="rk-accessory rk-zzz" stroke={RACKY_COLORS.ledMaintenance} strokeWidth="9">
        <path className="rk-z rk-z-1" d="M300 128H322L300 152H322" />
        <path className="rk-z rk-z-2" d="M326 102H342L326 120H342" />
        <path className="rk-z rk-z-3" d="M345 80H357L345 94H357" />
      </g>
      <g className="rk-accessory rk-wrench" stroke="#bfe7ff" strokeWidth="9">
        <path d="M320 258L346 232M334 220Q345 210 356 218L346 228L350 236L358 240L348 250Q356 260 346 270Q333 278 320 266Q310 254 320 240" />
      </g>
      <g className="rk-accessory rk-gear" stroke={RACKY_COLORS.heartbeat} strokeWidth="8">
        <circle cx="348" cy="262" r="15" />
        <path d="M348 238V246M348 278V286M324 262H332M364 262H372M331 245L337 251M359 273L365 279M365 245L359 251M337 273L331 279" />
      </g>
    </g>
  )
}
