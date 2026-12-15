#!/usr/bin/env bun
/**
 * Regenerates static Rackonte brand assets from the canonical Racky geometry.
 * Run with: bun run brand:generate
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  RACKY_COLORS,
  RACKY_PATHS,
} from '../apps/web/src/components/branding/racky/racky-geometry.ts'

const root = path.resolve(import.meta.dir, '..')

function write(file: string, content: string): void {
  const target = path.join(root, file)
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, `${content.trim()}\n`)
}

function join(...parts: string[]): string {
  return path.join(...parts)
}

function markSvg(size = 64, background?: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="${size}" height="${size}" role="img" aria-label="Rackonte">
${background ? `  <rect width="64" height="64" rx="12" fill="${background}"/>\n` : ''}  <rect x="9" y="40" width="46" height="17" rx="5" fill="${RACKY_COLORS.server}"/>
  <rect x="13" y="43" width="38" height="11" rx="3" fill="${RACKY_COLORS.display}"/>
  <path d="M18 49H23L26 44L30 53L33 47H40" fill="none" stroke="${RACKY_COLORS.heartbeat}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="49" cy="48.5" r="2" fill="${RACKY_COLORS.ledHealthy}"/>
  <path d="${RACKY_PATHS.head}" transform="translate(12 2) scale(0.1)" fill="${RACKY_COLORS.fur}" stroke="${RACKY_COLORS.outline}" stroke-width="32" stroke-linejoin="round"/>
  <path d="${RACKY_PATHS.muzzle}" transform="translate(12 2) scale(0.1)" fill="${RACKY_COLORS.muzzle}"/>
  <path d="${RACKY_PATHS.maskLeft}" transform="translate(12 2) scale(0.1)" fill="${RACKY_COLORS.mask}"/>
  <path d="${RACKY_PATHS.maskRight}" transform="translate(12 2) scale(0.1)" fill="${RACKY_COLORS.mask}"/>
  <circle cx="23" cy="19" r="2.2" fill="${RACKY_COLORS.muzzle}"/>
  <circle cx="40" cy="19" r="2.2" fill="${RACKY_COLORS.muzzle}"/>
  <circle cx="22.2" cy="18.2" r="0.9" fill="#0b1427"/>
  <circle cx="39.2" cy="18.2" r="0.9" fill="#0b1427"/>
</svg>`
}

function fullSvg(options: { background?: string; title?: string } = {}): string {
  const title = options.title ?? 'Racky, the Rackonte raccoon mascot holding a server'
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="400" height="400" role="img" aria-label="${title}">
  <title>${title}</title>
${options.background ? `  <rect width="400" height="400" fill="${options.background}"/>\n` : ''}  <g stroke="${RACKY_COLORS.outline}" stroke-width="10" stroke-linejoin="round" stroke-linecap="round" fill="${RACKY_COLORS.fur}">
    <g>
      <path d="${RACKY_PATHS.earLeft}"/>
      <path fill="${RACKY_COLORS.furDark}" stroke="none" d="${RACKY_PATHS.earInnerLeft}"/>
      <path d="${RACKY_PATHS.earRight}"/>
      <path fill="${RACKY_COLORS.furDark}" stroke="none" d="${RACKY_PATHS.earInnerRight}"/>
      <path d="${RACKY_PATHS.head}"/>
      <path fill="${RACKY_COLORS.muzzle}" stroke="none" d="${RACKY_PATHS.muzzle}"/>
      <g stroke="none" fill="${RACKY_COLORS.mask}">
        <path d="${RACKY_PATHS.maskLeft}"/>
        <path d="${RACKY_PATHS.maskRight}"/>
      </g>
      <g fill="none" stroke="${RACKY_COLORS.muzzle}" stroke-width="15">
        <path d="${RACKY_PATHS.browLeft}"/>
        <path d="${RACKY_PATHS.browRight}"/>
      </g>
      <g fill="#0b1427">
        <ellipse cx="130" cy="187" rx="26" ry="31"/>
        <ellipse cx="270" cy="187" rx="26" ry="31"/>
      </g>
      <g fill="white">
        <circle cx="122" cy="176" r="10"/><circle cx="139" cy="198" r="5"/>
        <circle cx="262" cy="176" r="10"/><circle cx="279" cy="198" r="5"/>
      </g>
      <g fill="${RACKY_COLORS.cheek}" stroke="none">
        <ellipse cx="94" cy="215" rx="16" ry="8"/>
        <ellipse cx="306" cy="215" rx="16" ry="8"/>
      </g>
      <ellipse cx="200" cy="225" rx="50" ry="33" fill="${RACKY_COLORS.muzzle}" stroke="none"/>
      <path fill="${RACKY_COLORS.outline}" stroke="none" d="${RACKY_PATHS.nose}"/>
      <path d="${RACKY_PATHS.smile}" fill="none" stroke-width="7"/>
    </g>
    <g>
      <rect x="51" y="264" width="298" height="110" rx="23" fill="${RACKY_COLORS.server}"/>
      <rect x="65" y="277" width="270" height="82" rx="15" fill="${RACKY_COLORS.display}" stroke="none"/>
      <path d="${RACKY_PATHS.heartbeat}" stroke="${RACKY_COLORS.heartbeat}" stroke-width="10" fill="none"/>
      <circle cx="302" cy="329" r="9" fill="${RACKY_COLORS.ledHealthy}" stroke="none"/>
      <path d="M92 321V337M108 321V337" stroke="${RACKY_COLORS.serverDetail}" stroke-width="7"/>
    </g>
    <g fill="${RACKY_COLORS.paw}">
      <rect x="58" y="242" width="72" height="57" rx="28" transform="rotate(-8 94 270)"/>
      <path stroke-width="6" fill="none" d="M86 298L84 285M106 296L104 283"/>
      <rect x="270" y="242" width="72" height="57" rx="28" transform="rotate(8 306 270)"/>
      <path stroke-width="6" fill="none" d="M314 298L316 285M294 296L296 283"/>
    </g>
  </g>
</svg>`
}

function compactSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="400" height="400" role="img" aria-label="Simplified Racky mascot for small sizes">
  <title>Simplified Racky mascot for small sizes</title>
  <g stroke="${RACKY_COLORS.outline}" stroke-width="12" stroke-linejoin="round" stroke-linecap="round" fill="${RACKY_COLORS.fur}">
    <path d="${RACKY_PATHS.earLeft}"/>
    <path d="${RACKY_PATHS.earRight}"/>
    <path d="${RACKY_PATHS.head}"/>
    <path fill="${RACKY_COLORS.muzzle}" stroke="none" d="${RACKY_PATHS.muzzle}"/>
    <g stroke="none" fill="${RACKY_COLORS.mask}">
      <path d="${RACKY_PATHS.maskLeft}"/>
      <path d="${RACKY_PATHS.maskRight}"/>
    </g>
    <g fill="#0b1427" stroke="none">
      <ellipse cx="130" cy="187" rx="25" ry="29"/>
      <ellipse cx="270" cy="187" rx="25" ry="29"/>
    </g>
    <g fill="white" stroke="none">
      <circle cx="122" cy="176" r="10"/><circle cx="262" cy="176" r="10"/>
    </g>
    <path fill="${RACKY_COLORS.outline}" stroke="none" d="${RACKY_PATHS.nose}"/>
    <path d="${RACKY_PATHS.happyMouth}" fill="none" stroke-width="9"/>
    <rect x="51" y="264" width="298" height="110" rx="23" fill="${RACKY_COLORS.server}"/>
    <rect x="65" y="277" width="270" height="82" rx="15" fill="${RACKY_COLORS.display}" stroke="none"/>
    <path d="${RACKY_PATHS.heartbeat}" stroke="${RACKY_COLORS.heartbeat}" stroke-width="13" fill="none"/>
    <circle cx="302" cy="329" r="12" fill="${RACKY_COLORS.ledHealthy}" stroke="none"/>
    <g fill="${RACKY_COLORS.paw}">
      <rect x="58" y="242" width="72" height="57" rx="28" transform="rotate(-8 94 270)"/>
      <rect x="270" y="242" width="72" height="57" rx="28" transform="rotate(8 306 270)"/>
    </g>
  </g>
</svg>`
}

write('apps/web/public/brand/racky-mark-badge.svg', markSvg(64, RACKY_COLORS.display))
write('apps/web/public/favicon.svg', markSvg(64))
write('apps/web/public/brand/racky-mark.svg', markSvg(64))
write('apps/web/public/brand/racky-compact.svg', compactSvg())
write('apps/web/public/brand/racky.svg', fullSvg())
write('docs/assets/racky.svg', fullSvg())
write(
  'docs/assets/racky-light.svg',
  fullSvg({ background: '#f7f9fc', title: 'Racky on a light background' }),
)
write(
  'docs/assets/racky-dark.svg',
  fullSvg({ background: '#0b111c', title: 'Racky on a dark background' }),
)
console.log('Generated Rackonte brand assets from canonical Racky geometry.')

const rasterSources: Array<[string, string, number]> = [
  ['apps/web/public/brand/racky-mark-badge.svg', 'apps/web/public/favicon-32x32.png', 32],
  ['apps/web/public/brand/racky-mark-badge.svg', 'apps/web/public/apple-touch-icon.png', 180],
  ['apps/web/public/brand/racky-mark-badge.svg', 'apps/web/public/brand/racky-icon-192.png', 192],
  ['apps/web/public/brand/racky-mark-badge.svg', 'apps/web/public/brand/racky-icon-512.png', 512],
]
const hasRsvg =
  Bun.spawnSync(['sh', '-c', 'command -v rsvg-convert'], { stdout: 'pipe' }).exitCode === 0
if (hasRsvg) {
  for (const [source, destination, size] of rasterSources) {
    const result = Bun.spawnSync(
      [
        'rsvg-convert',
        '-w',
        String(size),
        '-h',
        String(size),
        join(root, source),
        '-o',
        join(root, destination),
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    )
    if (result.exitCode !== 0) {
      throw new Error(`rsvg-convert failed for ${destination}: ${result.stderr.toString()}`)
    }
  }
} else if (rasterSources.some(([, destination]) => !existsSync(join(root, destination)))) {
  console.warn('rsvg-convert unavailable; committed raster icons were left unchanged.')
}
