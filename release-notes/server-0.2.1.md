## Added

- Official Rackonte release preparation, validation, signing-key diagnostics, signed catalog merge/revocation and manifest tooling.
- Official distribution identity and update-source integration for GitHub Releases, GHCR and the signed static catalog on GitHub Pages.
- Coordinator-managed native staging with operator-owned `dashboard-approved` policy, independent catalog/archive verification and expiring installation plans; legacy manual approval remains supported.
- Release review experience with safe Markdown notes, real preflight checks, scheduled updates, expected-restart reconnection, recovery reporting and per-user reminders or skipped versions.
- Release-level agent architecture downloads that verify cached artifacts without initiating deployment.

## Improved

- Update discovery adds non-blocking scheduling, conditional HTTP requests, overlap protection, bounded retry backoff and stale-catalog reporting.
- Signed catalog verification supports multiple trusted keys, immutable artifact updates, generation tracking and release revocation.
- Release notifications distinguish new releases, reminders, failures, recovery and manual intervention.
- Go agent module and build metadata moved to `github.com/virgile953/rackonte` with the module path derived during release builds.

## Fixed

- GitHub Pages catalog publication uses GitHub Actions deployment mode with a persistent `gh-pages` catalog branch, serialized retries and anonymous post-deployment verification.
- Catalog publication refuses unexpected remotes, accidental test-runtime network pushes and immutable release mutations.
- Official source selection is rejected when no trusted verification key is configured.
- Responsive overflow in software update settings on narrow layouts.

## Compatibility

- Server version `0.2.1`, agent version `0.6.3`, API `v1`, agent protocol `1`.
- Database migration remains `0011_software_updates`; no new migration is introduced.
- Existing native manual `approval.json` installations and custom signed/offline sources remain supported.

## Upgrade instructions

Back up the SQLite database and preserve the environment file, secrets and operator trust keys before upgrading. For native Linux installations with the coordinator, stage the signed release archive and catalog and approve the update; the coordinator verifies the archive, creates a database backup, activates atomically and checks readiness and version. For Docker Compose or Dokploy, pin the new image version and redeploy while keeping persistent volumes.

## Rollback considerations

Restore the verified pre-upgrade database backup before starting an older server if a newer schema migration was applied. Retain the previous release archive and coordinator backup until the new version is confirmed healthy. Recovery of a failed unchanged-schema activation is reported separately from success.
