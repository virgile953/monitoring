# Changelog

Rackonte maintains independent server and agent component versions. Release notes for each version
are canonical under [`release-notes/`](release-notes/) and are reused by GitHub Releases, the signed
release catalog and the in-app software update dialogs. See
[`docs/versioning.md`](docs/versioning.md) and [`docs/releases.md`](docs/releases.md).

This file records implementation milestones rather than replacing per-release notes.

## Unreleased

- Official release preparation/validation/doctor/catalog/publication workflows for the public
  `virgile953/rackonte` repository, including fail-closed signing, multi-architecture GHCR images,
  GitHub Pages signed catalog and anonymous post-publication verification.
- Official distribution metadata embedding, default discovery for official installations,
  conditional discovery with overlap protection/backoff/staleness, multi-key signature trust,
  release revocation, per-user reminders/skipped versions and safe Markdown release notes.
- Release-level agent architecture acquisition separate from deployment, distinct-release navbar
  update menu, and native coordinator `dashboard-approved` policy with independent catalog/artifact
  verification and expiring installation plans.
- Rehearsal, tests and operational documentation for release lifecycle, catalogs, signing,
  troubleshooting and installation migration.
