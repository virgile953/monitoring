# Known limitations and remaining backlog

This document distinguishes implemented behavior from unfinished work. Nothing below is silently
enabled or presented as complete.

## Known limitations

- **Docker monitoring is optional and not provisioned by default.** The agent can read the Docker
  API over a Unix socket, but a read-only socket mount is not truly read-only. The shipped systemd
  unit does not grant Docker access. Use a narrowly scoped socket proxy if needed; a production-ready
  proxy is not bundled.
- **SMART health is reported as unavailable.** Implementing it requires a separate restricted helper
  and capability design; the agent does not run as root.
- **Agent config changes to CPU/memory/network interval and heartbeat interval do not take effect
  until the agent restarts.** Collector intervals and monitored services update live. This is a
  known implementation gap.
- **Package update collection supports apt-based Ubuntu/Debian only.** Other distributions report
  unavailable rather than zero. Security-update counts rely on repository naming and are advisory.
- **Local network counters are not provider billing.** Quotas are estimates from OS counters; gaps,
  offloaded traffic, provider measurement points and free-tier rules can differ. Incomplete periods
  are flagged, never silently filled.
- **No per-service traffic attribution** (for example Jellyfin) is attempted without service-level
  measurements.
- **Agent release manifest signing is enforced by the server, but no automatic fleet update UI is
  provided.** Updates are initiated per machine through the API/admin action and use the restricted
  SSH worker; machines without SSH require manual reinstall. Only one update at a time is supported.
- **S3-compatible offsite backups are not implemented.** Local verified backups meet the core
  requirement; offsite storage is an enhancement.
- **Docker Compose provisioning worker** is an optional profile. It needs a bind-mounted dedicated key
  directory and a shared database volume; it is not a drop-in replacement for every Dokploy setup.
- **Browser notifications and email templates are minimal.** SMTP, Discord, Telegram and generic
  webhooks are implemented with persistent retries, but delivery depends on external services.
- **Read-only viewer role exists in the API/auth model**, but the UI does not hide every admin control
  for viewers; the server still enforces authorization. Improving UI affordances is on the backlog.
- **No multi-node central clustering or HA.** SQLite and one central process are deliberate.
- **No arbitrary remote execution, interactive terminal, container restart or package installation
  from the UI.** This restriction is intentional.
- **The tests cover critical domain behavior, not every UI path.** Playwright covers login, overview,
  machine detail, navigation, settings and mobile; destructive provisioning against real remote hosts
  is not part of CI.

## Post-MVP backlog

1. Docker socket proxy packaging and least-privilege SMART helper.
2. Hot-reload snapshot and heartbeat intervals on agent config updates, with acknowledgement.
3. Agent update UI with per-machine release selection and rollback status timeline.
4. Encrypted S3-compatible backup destination and restore verification job.
5. Viewer-specific UI (hide admin-only actions) and finer-grained RBAC.
6. Service restart actions with explicit allowlist, approval and audit.
7. More distribution collectors (RPM/dnf, apk) and virtualization-specific inventory.
8. Per-interface accounting preview and a guided quota-group onboarding flow.
9. More comprehensive protocol fuzz/property tests and remote provisioning integration tests.
10. Optional multi-node ingestion/HA design if scale genuinely requires it; do not add it preemptively.
