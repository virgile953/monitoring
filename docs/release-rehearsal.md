# Release rehearsal and verification

## Local isolated rehearsal

`bun run release:rehearse` creates disposable SQLite databases, temporary signing identities,
loopback release storage and synthetic machines. It exercises discovery, download/cache,
verification failures, agent rollout completion/rollback and native server replacement while
never contacting real release infrastructure, machines or notification destinations.

The rehearsal builds packaged server and agent fixtures and runs the coordinator's native adapter
with process control in temporary directories (not systemd). It verifies configuration and data
preservation, backup creation, health/version verification and recovery with a deliberately
unhealthy fixture release. The dedicated coordinator-managed staging test additionally verifies
dashboard-approved `prepare` with independent catalog signature/publication key checks, archive
safety validation, migration equality, installation plan expiry/state fingerprint, and extraction
from coordinator-controlled state.

## What is and is not proven locally

- Proven locally and in automated tests: release preparation/notes validation, catalog merge
  immutability/generation, signing and multi-key verification, release archive reproducibility,
  official metadata embedding, update discovery/ETag/limits/backoff/overlap prevention,
  reminders/skips, coordinator-managed staging, lifecycle scheduling/cancellation/missed windows,
  backup integrity check, recovery and intervention classification, frontend type/build checks.
- Requires GitHub activation verification: Pages publication, GHCR multi-architecture image
  push/digest/SBOM/provenance, branch/environment protections, real `RELEASE_SIGNING_PRIVATE_KEY`,
  anonymous public downloads from GitHub.
- Requires a disposable real systemd host: polkit start/stop via service manager, ownership/ACL
  permissions, reboot/crash interruption, real coordinator service restart during update. Use
  `bun run rehearse:systemd` (`scripts/native-systemd-rehearsal.ts`) on a throwaway VM as described in
  [native-systemd-rehearsal.md](native-systemd-rehearsal.md). Process adapter tests and local Bun
  process replacement do not claim production systemd validation; the systemd harness is not run on
  the developer workstation.
- Real ARM64 binary execution under emulation may be limited to Go protocol cross-compiled tests
  and architecture metadata/file checks; mixed-architecture rollouts are validated with
  architecture-aware fixtures and artifact selection.

## Maintainer rehearsals

Use `bun run release:dry-run`, `bun run release:verify <out> --key <dry-run-public-key.pem>`,
`bun run release:rehearse`, `bun run test:release`, `bun run check` and CI workflows before
tagging. All dry-run artifacts use ephemeral identities labelled development/non-official and can
never be promoted to official releases.
