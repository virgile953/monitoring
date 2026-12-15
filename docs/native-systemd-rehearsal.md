# Real systemd native update rehearsal

`scripts/native-systemd-rehearsal.ts` is a disposable-VM integration harness for the actual native
release archives, systemd units, polkit policy, coordinator socket, SQLite WAL backup and real
application replacement. It is deliberately **not** run on a developer workstation or production
host. `bun run release:rehearse` uses the lower-level process adapter and remains a separate test;
passing that adapter test is not a claim of real systemd validation.

## Current validation status

The local development environment has no usable disposable VM/machine image (only user-mode
`qemu-*-static` binaries, no `qemu-system-*`/libvirt, and `/dev/kvm` cannot be used without a VM
image/tooling). The harness and fixture generator are implemented and their artifact/provider
logic is covered by automated tests, but the complete real systemd run has **not** been executed in
this environment. Run the steps below in a disposable VM; do not run them against the host or any
existing Rackonte installation.

## VM requirements and bootstrap

Recommended: Ubuntu 24.04 LTS amd64 (or Debian 12), 2 vCPU, 2 GB RAM, 8 GB free disk, UEFI/BIOS VM
with systemd as PID 1 and polkit active. No Docker or existing Rackonte installation is required.
The VM must not see production data, keys or the developer host filesystem.

1. Create/provision a throwaway VM (example with any existing virtualization tooling you already
   have installed; do not install host virtualization packages without authorization):

   ```bash
   # Example only if you already have virt-install/cloud-init or a local VM UI.
   # Use an official Ubuntu 24.04 cloud image or ISO, 2 vCPU / 2 GB RAM / 8 GB disk.
   ```

2. Inside the VM, install prerequisites:

   ```bash
   sudo apt-get update
   sudo apt-get install -y git curl ca-certificates tar diffutils util-linux policykit-1 systemd
   curl -fsSL https://bun.sh/install | bash
   sudo ln -sf "$HOME/.bun/bin/bun" /usr/bin/bun
   git clone https://github.com/virgile953/rackonte.git /root/rackonte
   cd /root/rackonte
   git fetch --all --tags
   bun install --frozen-lockfile
   ```

   The harness also verifies or installs `/usr/bin/bun` and `/usr/local/bin/bun` from the running
   Bun binary (requiring Bun >= 1.3) before starting systemd services.

## Generate release fixtures

Generate temporary A/B/U release directories from genuinely distinct application revisions using
an ephemeral test signing identity; never use a production signing key for this rehearsal:

```bash
# In the VM checkout, from an isolated git history (use explicit revisions if your history differs)
bun run rehearse:systemd:fixtures \
  --output /tmp/rackonte-systemd-fixtures \
  --revision-a 27faacb \
  --revision-b HEAD
```

The helper creates isolated git worktrees, builds real server archives for:

- **A** at the first coordinator-capable revision (lower version, e.g. `0.2.0`);
- **B** at the distinct newer revision (e.g. `0.2.1`);
- **U** at a higher version (e.g. `0.2.2`) with the host-architecture startup bundle patched to
  fail and its artifact checksum/size/catalog signature updated.

It writes `fixtures.json`, temporary `signing-key.pem`/`public-key.pem`, release directories and
`env.sh`. It verifies both revisions differ in application source/commit and preserves all release
signatures/checksums. All generated notes must remain untouched; the output directory is temporary.

## Run the simulation

```bash
source /tmp/rackonte-systemd-fixtures/env.sh
export RACKONTE_DISPOSABLE_VM_CONFIRM=yes
sudo -E bun run rehearse:systemd
```

The harness refuses non-root, missing confirmation, non-systemd hosts, inactive polkit,
existing `/opt/rackonte`/`/etc/rackonte` or unsupported architectures. It stages artifacts into
version-specific directories (`artifacts/<version>/<filename>`) so identical production filenames
cannot overwrite each other, serves only explicitly registered paths from a loopback provider,
downloads **every** catalog-advertised artifact through that provider before starting installation,
and verifies HTTP success, version-specific URLs, byte lengths, SHA-256 digests and catalog entry
metadata. Startup fails fast on any mismatch.

It then exercises real systemd/polkit with root-owned operator trust/policy (`dashboard-approved`,
loopback HTTP allowed only by that explicit policy) and a coordinator socket owned by
`rackonte-updater:rackonte-control` mode 0660:

1. A → B healthy update: fresh prepare plan, admin confirmation, verified SQLite WAL backup, worker
   stop/start, atomic symlink replacement, health/version verification, preserved settings and
   database.
2. B → U unhealthy update: failed verification produces `recovered`, never success; B readiness is
   restored and pre-upgrade backup remains.
3. Scheduled operation persists across `systemctl restart rackonte-updater.service` and cancels
   safely.
4. Operator trust/ownership/permissions and active service invariants.
5. Interrupted operation: kill the coordinator during `checking` on an unhealthy release, verify
   automatic restart classifies the record as `intervention` with backup preserved, perform manual
   operator recovery back to B, verify health/version and history. No automatic restore is claimed.

## Results, logs and cleanup

A machine-readable result is written to `$RACKONTE_REHEARSAL_REPORT_FILE` (default
`/tmp/rackonte-systemd-rehearsal-report.json`) with status, host kernel/virtualization, release
commits/versions, artifact integrity results, step results, invariants and any error (no secrets).
Pass requires exit code 0 and report `status: "passed"`, `artifactIntegrity.passed: true`, all five
step names passed, both service/socket/ownership invariants correct and restored B health.

Inspect logs with `journalctl -u rackonte-updater -u rackonte -u rackonte-provisioner`; backups are
under `/var/lib/rackonte-updater`. Services are stopped on exit unless
`RACKONTE_REHEARSAL_KEEP_SERVICES=1`. Destroy/revert the VM after collecting results. Do not keep
rehearsal signing keys, release directories or databases.

Manual cleanup in the disposable VM (never on a real host):

```bash
sudo systemctl disable --now rackonte.service rackonte-provisioner.service rackonte-updater.service 2>/dev/null || true
sudo rm -rf /opt/rackonte /etc/rackonte /var/lib/rackonte /var/lib/rackonte-updater \
  /var/lib/rackonte-provisioner /etc/systemd/system/rackonte.service \
  /etc/systemd/system/rackonte-provisioner.service /etc/systemd/system/rackonte-updater.service \
  /etc/systemd/system/rackonte.service.d /etc/polkit-1/rules.d/50-rackonte-updater.rules \
  /usr/local/lib/rackonte-updater.js /tmp/rackonte-systemd-fixtures
sudo systemctl daemon-reload
```

## Coverage limits

The harness covers real systemd/polkit healthy upgrade, unhealthy recovery, scheduled
restart/cancellation, trust/socket ownership, WAL/SQLite backup and interrupted-checking
intervention plus manual recovery. It does not simulate sudden power loss or an interrupted
activation with destructive intervention restore; those remain documented manual procedures in
[server-updates.md](server-updates.md).
