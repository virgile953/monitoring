# Implementation report

## Current release status (2026-12-13)

- The supported/default agent runtime is the Go implementation in `apps/agent-go`, version
  `0.6.0`, published in the signed manifest as `stable` for `amd64` and `arm64`.
- The `0.6.0` release adds centralized speedtest settings, the external server registry, and
  automatic port/server fallback (`speedtest-fallback`).
- The signed `latestCompatible` release is the Go agent. Historical Bun releases `0.1.0` through
  `0.3.0` remain available in the production release history; `0.3.0` is also retained in the signed
  manifest.
- The TypeScript agent in `apps/agent` is legacy and frozen at `0.3.0`; it is not updated or built by
  the default `bun run agent:build` workflow.
- Sensitive dashboard operations require a session younger than 24 hours (previously 15 minutes).

Verification for the `0.6.0` release (2026-12-13): Biome lint (229 files), all eight workspace
typechecks, `bun run test` (78 tests, 999 assertions), `bun run test:e2e` (20 Playwright tests) and
`bun run build` pass; the Go agent's `go vet` and `go test ./...` pass. Migration `0009` and the
11-server factory registry were exercised on a private reference deployment where every online
machine reported the signed `0.6.0` agent with the `speedtest-fallback` capability.

## Summary

A self-hosted infrastructure monitoring platform is implemented as a Bun monorepo with one central
Bun/Hono/SQLite application, a compiled Go Linux agent, a React/Vite frontend and an optional
restricted SSH provisioning worker. Agents use outbound authenticated WebSockets; the dashboard uses
an authenticated browser WebSocket plus REST history. There is no mandatory cloud dependency,
PostgreSQL, Redis, Kubernetes, Next.js or microservice split.

Verified state at the original hand-off:

- All eight TypeScript workspaces typecheck under strict settings.
- Biome lint/format is clean.
- 33 unit/integration tests pass (`bun run test`).
- 12 Playwright browser tests pass.
- The production frontend and bundled server build successfully; a bundled server was smoke-tested
  with real SQLite migrations and health/readiness.
- A compiled x64 agent enrolled against a real server, connected, reported live CPU/memory/disk/
  network/filesystem/hardware/Tailscale telemetry, persisted history across queries, and reconnected
  as an auto-approved machine. The 0.3.0 x64/ARM64 artifacts are built and signed; a real agent was
  additionally exercised for remote commands, latency-plan execution and the process collector on a
  Linux host with hundreds of running processes. The Go agent `0.6.0` is now the signed stable
  release for both architectures; the Bun 0.3.0 entries above remain historical.

## Architectural decisions

- **Two listeners.** Dashboard traffic on 3000 and agent ingress on 3001 are separate Bun servers,
  allowing distinct reverse-proxy hostnames and Tailscale ACLs. The dashboard listener does not accept
  agent sockets.
- **Separate provisioning worker.** The HTTP process has no SSH code path. The worker is a second
  entrypoint with an explicit host allowlist, per-target approved fingerprints and a dedicated key
  directory. Jobs are persistent/leased in SQLite.
- **SQLite as the system of record.** WAL, foreign keys, prepared statements and WAL-aware backups
  keep deployment simple. Wide telemetry rows and min/max/avg/last/count rollups avoid a row per
  scalar metric.
- **Receipt time versus observation time.** Connectivity uses server receipt timestamps; history uses
  agent observation timestamps. Late historical batches cannot overwrite newer live state.
- **One protocol package.** Versioned Zod discriminated unions are shared by agent, server and browser
  DTOs. Protocol version 1 is enforced on announcement.
- **Bounded process observability.** Process lists use a separate report and an in-memory live
  snapshot with throttled durable writes. The agent sends executable basenames, never arguments or
  environment variables, and one-minute history is capped to a CPU/memory top set.

## Lifecycle and latency extension

- Persisted per-machine SSH management configuration with separate host-key approval, capability
  probes, passwordless-sudo state and exact service/container/backup authorizations.
- A typed action registry for agent refresh/restart, package planning/updates, service and container
  start/stop/restart, backup units, reboot/shutdown and Wake-on-LAN. The browser never handles SSH
  credentials; only the isolated worker runs fixed, validated commands.
- Signed agent updates with architecture/protocol checks, checksum and manifest verification, atomic
  replacement, new-session plus fresh-telemetry verification, automatic binary rollback, explicit
  signed-release rollback, and canary-first persistent fleet rollouts.
- Maintenance suppression around disruptive/high-risk operations and explicit polling of reboot and
  shutdown outcomes without inventing success.
- Approved directional latency pairs over Tailscale, LAN/private or public addresses using ICMP, TCP or
  Tailscale ping; raw/5m/1h/1d storage; RTT, jitter, loss and direct/relayed path; a matrix with explicit
  stale/unsupported/unconfigured states and rate-limited alert evaluation.

## Implemented functionality

- Better Auth sessions, disabled public registration, admin bootstrap, roles, TOTP 2FA, self-service
  password changes, session revocation and 24-hour recent-auth checks for sensitive operations.
- Persistent machine identity, single-use enrollment tokens, pending approval, duplicate-identity
  rejection, credential rotation/recovery and revocation.
- Agent daemon: boot/session IDs, outbound WSS, heartbeats, sequence dedupe, bounded buffering,
  exponential backoff with jitter, graceful shutdown, collector isolation, configurable intervals and
  optional Docker/systemd/update/GPU/Tailscale collectors. The Go agent is the supported runtime; the
  legacy TypeScript agent remains available at 0.3.0.
- CPU, memory, filesystem, disk I/O, per-interface network, temperature, hardware, OS and update
  collection from `/proc`, `/sys` and native interfaces, with shell fallbacks only where needed.
- Presence/lifecycle states, expected-offline policies, maintenance mode, availability events and
  reboot/agent-restart detection.
- Capacity-weighted overview, machine list/detail pages, live charts, historical ranges, network
  accounting, hourly/daily usage, provider quota groups and projections.
- A btop-like machine Processes tab with sorting by CPU, CPU-lazy, resident memory, command and PID,
  filtering, stale/offline indication, and per-process CPU/memory history on selection. The list is
  bounded, and process command lines and environments are explicitly excluded.
- Rollups, retention, rollup-gated raw deletion, duplicate-safe aggregation and storage reporting.
- Alert rules, deduplicated incidents, acknowledgement/resolution timelines, maintenance windows,
  webhook/Discord/Telegram/SMTP notifications with encrypted config and bounded retries.
- Synthetic HTTP/HTTPS/TCP/DNS/TLS monitors with private-target authorization and metadata endpoint
  blocking.
- SSH onboarding with host-key scanning/approval, persistent step-tracked jobs, checksum verification,
  systemd installation, enrollment/telemetry confirmation, controlled updates and rollback.
- Verified `VACUUM INTO` backups, integrity checks, retention and restoration documentation.
- Responsive dashboard shell with command palette, search, dark/light/system themes, filters, card and
  table views, loading/error/empty/reconnect/stale states and mobile navigation.
- Dockerfile/Compose, systemd units, Caddy, Traefik and Tailscale examples, installer/uninstaller,
  environment template, architecture, security, operations, backup, benchmark and limitations docs.

## Database design

Identity/inventory (`machines`, credentials, enrollment tokens, inventory, collector state, sessions,
availability events), telemetry (snapshots plus filesystem/disk/network samples, bounded process
state/history and resolution rollups), network accounting (interfaces, counter state, hourly/daily usage, quota groups), monitoring
(containers, services, synthetic monitors/checks), response (rules, incidents/events, destinations,
notification jobs/logs), provisioning/releases and audit/settings/backups. All timestamps are integer
epoch milliseconds except Better Auth compatibility tables. Unique `(machine, session, sequence)`
prevents duplicate ingestion.

## Agent protocol

The agent opens `GET /ws/agent` with a Bearer machine credential, then announces machine ID, protocol
and agent versions, boot/session IDs, OS/architecture, collectors/interfaces and optional Tailscale
state. The server verifies the credential/machine match and sends `hello_ok` with collector config.
Heartbeats, telemetry batches, inventory, containers, services, updates, processes and collector
state are sequenced JSON messages. Acknowledgements advance the agent's buffer. Errors are typed; protocol
mismatch, revocation and duplicate identity are explicit. Dashboard clients receive an authoritative
snapshot on connect/reconnect and then filtered incremental events.

## Security boundaries

See [security.md](security.md). In brief: private dashboard by default, Better Auth + optional TOTP,
machine credentials scoped to one machine, hashed single-use enrollment tokens, no inbound agent
listener, hardened non-root agent, encrypted notification secrets, strict SSH host verification and
allowlisted provisioning, SSRF protections, message/rate limits, redaction and path-traversal-safe
static serving.

## Tests and measurements

- Unit/integration: collectors/parsers, process `/proc` parsing/CPU math, process state dedupe and
  history throttling, enrollment expiry/reuse, credential revocation, duplicate and out-of-order
  telemetry, session mismatch, network counter reset accounting, availability transitions,
  expected-offline suppression, alert deduplication and verified database backup/restore.
- Browser: login failure, authenticated dashboard, live simulated machines, machine detail and process
  tabs, Network/Services/Alerts navigation, sign out, settings persistence, mobile navigation,
  lifecycle action/management tabs, fleet rollout preview and latency matrix.
- Measured on one x86-64 development host: 962 snapshots/s ingestion, ~981 bytes/snapshot, 3.58 ms
  overview, 2–3 ms history queries, ~99 MB central RSS, ~73 MB agent RSS, ~0.1–0.3% CPU. See
  [benchmarks.md](benchmarks.md) for the full table and caveats.

## Deployment

Standalone: build, install to `/opt/monitoring`, create the monitoring user and data/config
directories, install the systemd units, set `/etc/monitoring/monitoring.env`, run migrations
automatically at startup, and put Caddy/Traefik in front of the two listeners. Docker: Buildx
multi-arch image and Compose, with an optional isolated provisioner profile. Full steps:
[deployment.md](deployment.md).

## Known limitations

See [limitations.md](limitations.md). Notably: Docker/SMART collectors require an external restricted
helper/proxy and are not enabled by default; some interval changes require an agent restart; package
updates are apt-only; local counters are not cloud billing; S3 offsite backups are not implemented; no HA or arbitrary
remote execution.

## Remaining backlog

The prioritized list is in [limitations.md](limitations.md). The highest-value next items are a
packaged Docker socket proxy plus SMART helper, live interval acknowledgement and encrypted S3
backups.
