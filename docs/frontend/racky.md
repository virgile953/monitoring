# Racky mascot system

Racky is the Rackonte raccoon mascot: a small blue-grey raccoon holding a server with a heartbeat display and status LED. The canonical artwork is the inline SVG React component under `apps/web/src/components/branding/racky/`. Racky is presentation-only: he never determines monitoring health, evaluates thresholds, performs operations, fetches monitoring APIs, opens WebSockets or starts polling. Application wrappers pass already-authorized presentation state into the component.

## Architecture

```text
apps/web/src/components/branding/
├── racky-brand.tsx             # application wrapper reading local preferences
├── rackonte-mark.tsx           # static simplified mark / hidden-mascot fallback
└── racky/
    ├── racky.tsx               # public SVG component and composition
    ├── racky.types.ts          # typed status, reaction, interaction and props
    ├── racky-geometry.ts       # canonical paths/colors shared with asset generator
    ├── racky-eyes.tsx          # mask, brows, sleep arcs, eyes, pupils, highlights
    ├── racky-face.tsx          # muzzle, cheeks, nose, mouth expressions
    ├── racky-paws.tsx          # articulated paws, claw detail and cover arms
    ├── racky-server.tsx        # stable server chassis, display, heartbeat, LED, symbols
    ├── racky-accessories.tsx   # floating question/search/wrench/gear/Z symbols
    ├── racky-status.ts         # pure application-health → mascot status resolver
    ├── racky-motion.ts         # pure motion/reaction/pointer math helpers
    ├── racky-preferences.ts    # local browser preference serialization
    ├── use-racky-motion.ts     # visibility, timers, reactions and pointer rAF tracking
    ├── use-racky-preferences.ts
    ├── racky.css               # keyframes, states, reactions, reduced motion
    └── index.ts
```

`apps/web/src/hooks/use-racky-status.ts` combines the existing overview query, live WebSocket connection status and connection grace period into `resolveRackyStatus`. `apps/web/src/features/racky-settings-card.tsx` exposes local appearance preferences in **Settings → General**.

## Component API

```tsx
import { Racky } from '@/components/branding/racky'

<Racky />
<Racky size={40} />
<Racky status="healthy" size={48} />
<Racky status="checking" size={160} animated />
<Racky status="incident" variant="compact" />
<Racky status="idle" interaction="follow-pointer" size={180} />
<Racky status="idle" interaction="cover-eyes" size={180} />
```

| Prop                 | Type                                                                                                      | Default  | Meaning                                                                |
| -------------------- | --------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------- |
| `size`               | number                                                                                                    | `48`     | Rendered square size in CSS pixels; SVG remains scalable.              |
| `className`          | string                                                                                                    | `''`     | Additional classes on the `<svg>`.                                     |
| `status`             | `idle \| healthy \| checking \| degraded \| incident \| maintenance \| disconnected \| updating \| empty` | `idle`   | Persistent expression and server display state.                        |
| `interaction`        | `none \| follow-pointer \| cover-eyes`                                                                    | `none`   | Pointer tracking or password privacy pose.                             |
| `variant`            | `full \| compact`                                                                                         | `full`   | Compact removes tiny details/accessories while preserving state cues.  |
| `animated`           | boolean                                                                                                   | `true`   | Disable motion while preserving expressions.                           |
| `label`              | string                                                                                                    | —        | Accessible name. Omit for decorative instances (`aria-hidden="true"`). |
| `reaction`           | `wave \| success \| failure \| recovery \| null`                                                          | `null`   | One-shot reaction.                                                     |
| `reactionKey`        | string \| number                                                                                          | —        | Stable event id; prevents replay on rerenders.                         |
| `onReactionComplete` | function                                                                                                  | —        | Called when the reaction timer completes.                              |
| `gaze`               | `center \| left \| right \| down \| server`                                                               | `center` | Attentive direction for form focus/operations.                         |
| `motionPreference`   | `full \| reduced \| static`                                                                               | `full`   | Motion override; system reduced-motion still wins.                     |
| `onClick`            | handler                                                                                                   | —        | Optional interaction hook.                                             |

Use `RackyBrand` in application surfaces: it reads the local preference store, resolves system reduced motion and swaps to `RackonteMark` when the mascot is hidden. The base `Racky` component does not fetch data, subscribe to the WebSocket, poll, import backend services or depend on authentication state. Every instance uses `useId()` for SVG definition identifiers so multiple instances are safe on one page.

## Persistent states

| Status         | Visual expression                                                             | Use                                                         |
| -------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `idle`         | Relaxed smile, double blink, subtle head motion, ear twitch, neutral LED      | Neutral/login/unknown health                                |
| `healthy`      | Happy mouth, bright eyes, green LED, traveling heartbeat highlight            | Reliable healthy fleet                                      |
| `checking`     | Curious mouth, downcast eyes, three animated dots, blue LED, alternating tilt | Initial load/manual check                                   |
| `degraded`     | Worried mouth, raised brows, amber LED, irregular heartbeat                   | Warning conditions, degraded/unreachable/unexpected offline |
| `incident`     | Frown, angled brows, red LED, exclamation mark, single settling reaction      | Actionable critical incident                                |
| `maintenance`  | Closed eyes, pause bars, purple LED, gentle breathing, floating Z             | Explicit all-maintenance state                              |
| `disconnected` | Confused/worried expression, grey LED, disconnected display symbol, tilt      | Lost monitoring connection after grace                      |
| `updating`     | Focused downward gaze, gear/wrench, active display glow, blue LED             | Real update/deployment/backup operation                     |
| `empty`        | Curious mouth, looking around, question mark on display and search accessory  | No machines configured                                      |

Animations use inline SVG, CSS keyframes, transforms, opacity and custom properties. No Motion, GIF, video, canvas, sprite sheet, Lottie or remote asset dependency was added. Heartbeat travel uses `stroke-dashoffset` over a clipped SVG path; status LED transitions use `fill`. Transform origins use `transform-box` with view-box/fill-box coordinates. The server remains outside the animated head group so it stays stable.

## One-shot reactions

`wave` (1.25 s), `success` (1.1 s), `failure` (0.9 s) and `recovery` (1.25 s) are presentation timers managed by `useRackyMotion`. They use a priority table (failure > recovery > success > wave), reject incompatible lower-priority replacement, deduplicate by `reactionKey`, clear on unmount, respect Strict Mode cleanup, and always fall back to the current persistent `status`. Critical `incident`/`disconnected` status cancels decorative reactions. No reaction state is persisted in the database.

Recovery is triggered only when an alarm state resolves to healthy without connection loss (`shouldTriggerRecovery`). It is not replayed on ordinary WebSocket reconnects. Server coordinator history completion/failure/recovery drives reactions in `ServerControl`; manual updates remain explicit and verified.

## Application state mapping

`resolveRackyStatus` is pure and takes an authoritative `OverviewDTO`-derived snapshot plus query/connection state:

```ts
resolveRackyStatus({
  connection: 'connected' | 'connecting' | 'disconnected',
  loading,
  hasData,
  stale,
  error,
  snapshot: {
    total,
    online,
    degraded,
    unreachable,
    maintenance,
    disabled,
    pending,
    expectedOffline,
    unexpectedOffline,
    activeIncidents,
    criticalIncidents,
    warningIncidents,
  },
  checking,
  updating,
})
```

Priority: initial loading/unavailable → disconnected after grace; stale data → idle; empty installation → empty; critical incidents → incident; warning/degraded/unreachable/unexpected offline → degraded; updating/checking when no higher condition; all non-disabled/non-pending/non-expected-offline machines in maintenance → maintenance; reliable online data with no active incidents → healthy; otherwise idle. Expected offline and disabled machines do not alarm. One maintenance machine in an active fleet never triggers sleeping. The application does not invent thresholds; it reuses `OverviewDTO` counts/incidents and existing server availability/maintenance semantics. `useRackyStatus` uses the existing `queryKeys.overview` endpoint (server authorization scope enforced) with a 15 s refetch interval and live invalidation, plus an 8 s reconnect presentation grace and a 45 s freshness guard so stale data cannot show healthy. The mascot itself makes no requests, opens no sockets and adds no polling loop.

## Login privacy behaviour

`apps/web/src/pages/login.tsx` uses a 156 px mascot on desktop and 112 px on mobile. On the login screen:

- Idle pointer tracking updates `--rk-look-x`, `--rk-look-y`, `--rk-head-tilt` directly via `requestAnimationFrame`; pointer coordinates are normalized around the SVG bounding rectangle and clamped to 7/5 SVG units and 3.5°. React does not rerender per pointer event. Tracking stops for touch/coarse pointers, reduced/static motion and when the privacy pose is active.
- Email focus sets attentive brows and downward gaze (`gaze="down"`, pointer tracking paused).
- Password focus and password visibility use `interaction="cover-eyes"`. Both paws transition 420 ms from the server to the eyes with added arm geometry, eyelids close, and the server remains still. The pose persists while the show-password toggle is visible even when focus moves. Leaving the password interaction lowers the paws and reopens eyes.
- The visibility toggle (`Show password` / `Hide password`) is accessible and does not inspect or forward password values, lengths or key events. Two-factor code focus also covers the eyes.
- Submission shows `checking`; failure triggers a brief `failure` reaction and keeps existing error feedback; success triggers a short happy reaction without delaying navigation.

The complete login flow and password handling remain unchanged; Racky only receives focus/visibility booleans.

## Preferences and reduced motion

**Settings → General → Racky mascot** stores browser-local preferences (`localStorage` key `rackonte-racky-preferences`; no database migration): Full animations, Reduced animations, Static mascot, and Show Racky (hidden shows the simple Rackonte mark in compact contexts). `prefers-reduced-motion: reduce` always overrides full animations. Reduced/static modes disable continuous breathing/blinks/hops/head tilts/pointer look/heartbeat glint/decorative particles and transitions, while preserving static expressions, LED colors and meaningful symbols. The password pose becomes an immediate static change. Preferences update via a cross-tab-safe external store with a cached snapshot.

## Performance

- No new dependencies or animation framework.
- Base Racky has no fetches, sockets, polling or database writes.
- Pointer tracking is event-driven and runs rAF only while smoothing toward a target; it cleans up listeners, timers and frames on unmount.
- IntersectionObserver pauses animations when offscreen; `visibilitychange` pauses hidden tabs; CSS `animation-play-state` pauses all animated children.
- Continuous movement uses only transforms, opacity, stroke dash offset and color; no animated width/height/layout properties; no SVG filters.
- Shared mascot instances in lists should not be animated: use `animated={false}`/`variant="compact"` or omit the mascot in every table row.

## Adding an expression or accessory

1. Keep the canonical viewBox `0 0 400 400` and color tokens in `racky-geometry.ts`.
2. Add geometry/path to the owning subcomponent (`racky-eyes`, `racky-face`, `racky-paws`, `racky-server`, `racky-accessories`) instead of duplicating unrelated paths.
3. Give visible variants a `rk-*` class and default `display: none`; expose only the matching `data-status`/`data-reaction`/`data-interaction` selector in `racky.css`.
4. Preserve layer order: head (ears/face/eyes) → server → paws/arms → accessories. Paws covering eyes must remain above the head; the server stays stable outside the head.
5. Use transforms/opacity with explicit `transform-origin`; keep motion subtle and non-flashing. Add reduced/static rules automatically through the existing motion selectors.
6. Add the state/accessory to the playground controls if it is user-visible, update this document, and add unit/Playwright assertions plus screenshots.

Contributor guidance: preserve the raccoon silhouette, blue-grey fur, dark mask, large eyes, white muzzle, pink cheeks, rounded ears, blue server chassis, heartbeat path and LED personality. Do not redesign proportions or add unrelated decorative effects when integrating Racky into a new surface. Keep Racky charming during onboarding, calm during incidents and appropriate for an always-on monitoring screen.

## Development playground

Run `bun run dev`, sign in, and open `/dev/racky`. The route and lazy chunk are compiled only when Vite runs in development mode (`import.meta.env.DEV`); production builds do not expose the route or include a playground chunk. It provides all statuses, reactions, cover/uncover pose, pointer tracking, compact/full variants, animation preferences, light/dark background toggle, mock login focus/visibility form, and size previews (16, 24, 32, 40, 64, 96, 160, 256, 400 px). It never contacts authentication services with the mock form.

## Branding assets

Canonical artwork lives in `racky-geometry.ts` and the React components. Generate derived assets with:

```bash
bun run brand:generate
```

This writes `apps/web/public/brand/racky.svg` (full), `racky-compact.svg` (simplified), `racky-mark.svg`, `racky-mark-badge.svg`, `favicon.svg`, plus raster `favicon-32x32.png`, `apple-touch-icon.png`, `racky-icon-192.png`, `racky-icon-512.png` (via `rsvg-convert` when available), and documentation previews `docs/assets/racky.svg`, `racky-light.svg`, `racky-dark.svg`. `apps/web/index.html` links the SVG/PNG favicon and Apple touch icon. Do not hand-maintain divergent large SVG path copies; update geometry and regenerate.

## Testing

```bash
bun test --preload ./tests/setup.ts tests/racky.test.ts
bunx playwright test tests/e2e/racky.spec.ts
bun run check
```

Unit tests cover the pure status resolver, empty/critical/warning/maintenance/expected-offline/stale/disconnected cases, motion preferences, pointer clamping, reaction priority, recovery gating, local preference fallback, SSR markup, accessible attributes, compact/static/reduced rendering and unique instance IDs. Playwright covers login pointer tracking, username attention, password cover/uncover, visibility interactions, rapid focus changes, failure reaction, mobile sizing, light/dark themes, reduced motion, sidebar healthy/incident/maintenance/empty/disconnected/recovery, collapsed sidebar/wave keyboard activation, software updates checking/updating/success/failure reactions, backups and preferences.

Visual review screenshots are captured under `/tmp/opencode/phase87-screenshots/` during local browser validation (not committed).
