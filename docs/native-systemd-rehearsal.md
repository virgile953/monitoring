# Real systemd native update rehearsal

`scripts/native-systemd-rehearsal.ts` is a disposable-VM integration harness for the actual
native release archives, systemd units, polkit policy, coordinator socket and application
replacement. It is deliberately **not** run on a developer workstation or production host. The
regular `bun run release:rehearse` uses a process adapter in temporary directories and is a
separate lower-level test; passing that adapter test is not a claim of real systemd validation.

## Prerequisites on the disposable VM

- A fresh disposable Linux VM (Ubuntu 24.04 or Debian 12 recommended) running systemd as PID 1
  with polkit and `systemctl`, plus Bun >= 1.3 at a stable path, GNU `tar`, `bun run` checkout of
  this repository, and root access inside the VM. Do not run on a host with an existing
  `/opt/rackonte` or `/etc/rackonte` installation—the harness refuses them.
- Two verified server release directories built from genuinely distinct git revisions/commits
  (A older, B newer, both Linux archive sets with signed `release-catalog.json` signed by
  `SIGNING_KEY_FILE`), plus a third verified server release directory at a newer version with an
  intentionally unhealthy application startup (for recovery testing). Build e.g. from isolated
  worktrees and note the differing `RELEASE.json.commit`.

## Run

```bash
# Inside the disposable VM only:
export RACKONTE_DISPOSABLE_VM_CONFIRM=yes
export SIGNING_KEY_FILE=/tmp/rehearsal-signing-key.pem   # test-only key
export PUBLIC_KEY_FILE=/tmp/rehearsal-public-key.pem
export RELEASE_A_DIR=/tmp/releases/server/<versionA>
export RELEASE_B_DIR=/tmp/releases/server/<versionB>
export RELEASE_UNHEALTHY_DIR=/tmp/releases/server/<versionU>
sudo -E bun run scripts/native-systemd-rehearsal.ts
```

The harness verifies release signatures, builds a local signed loopback catalog/provider (HTTP
allowed only by an explicit loopback `allowInsecureHttp` operator policy), extracts release A under
`/opt/rackonte/releases/<version>`, installs the real units/polkit/coordinator via
`deploy/scripts/setup-coordinator.sh`, writes operator-owned `public.pem`/`policy.json`
(`dashboard-approved`), starts the server/provisioner/updater services, clicks nothing manually and
drives the actual HTTP/dashboard-approved flow:

1. Healthy A → B upgrade: fresh prepare plan, administrator confirmation, verified SQLite backup,
   worker stop/start, atomic replacement, readiness/version verification, preserved settings.
2. Unhealthy U upgrade: deliberately failing application startup must produce `recovered` (not
   success) with a verified backup and restored B readiness/version.
3. Scheduled operation persists across `systemctl restart rackonte-updater.service` and can be
   cancelled before execution within the absolute window.
4. Socket mode (0660), operator trust/policy ownership (root:rackonte-control 0640), WAL/SQLite
   access and service/worker active state invariants.

All artifacts are local to the disposable VM; no GitHub release, container registry, Pages,
signing key or monitored machine is touched. The VM should be discarded/snapshotted after use.

## Interruption coverage and limits

The harness covers coordinator restart persistence with a scheduled operation. It does not
automatically SIGKILL mid-activation/health-check because that intentionally leaves an
`intervention`/manual-recovery state; for that scenario snapshot the VM, start an update, kill
`rackonte-updater.service` during `activating`/`checking`, reboot, then verify the intervention
state, preserved failed release/backup and manual recovery procedure documented in
[server-updates.md](server-updates.md). Real VM execution is required for full validation; CI
workflows and local tests cover archive/signature/process-adapter behavior but do not claim this
real systemd result.
