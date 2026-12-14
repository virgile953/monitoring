# Rackonte server upgrades

Start in **Settings → Software updates**. Discovery, automatic catalog refresh, automatic verified
downloads and installation have separate controls. An offline or failed check can leave a stale
verified catalog. Confirm the last successful check and operator release notes. Manual upgrades
are the default for every installation. No public project registry or signing key is assumed.

## Manual providers

- **Compose**. Verify a backup and retain the previous image. Keep the existing project name,
  networks, environment file, database volume, backup volume, artifact mounts and enabled profiles.
  Save MONITORING_IMAGE and MONITORING_VERSION in the existing Compose interpolation file.
  Remove conflicting shell overrides. The production template joins repository and tag with a colon.
  Confirm the resolved image and compare its digest to a trusted release record where available.
  Use the original Compose options with `docker compose pull`, `docker compose up -d` and
  `docker compose ps`. Recreate previously enabled workers with the same image.
- **Dokploy**. Open the configured DEPLOYMENT_ADMIN_URL or use the provider console. Save the
  approved immutable image reference in the application configuration. Preserve volume mounts,
  ingress, environment and worker configuration. Redeploy explicitly. Dokploy's
  [registry guidance](https://docs.dokploy.com/docs/core/applications/going-production)
  describes tag-specific triggering. Rackonte does not send webhooks, retain provider tokens or
  assume provider acceptance proves readiness.
- **Legacy native, development or unknown**. Follow [upgrading](upgrading.md) and the existing
  service manager. Keep a verified copy of the previous release, secrets and persistent data.

Check /api/v1/ready, /api/v1/health version, login, telemetry, expected migrations and worker
health. On failure preserve the failed database including WAL state and the pre-upgrade backup.
Review newer writes before authorizing a restore. Never start an older application against
incompatible migrations. See [rollback](rollback.md).

## Optional native coordinator

This is a constrained staging feature. The rehearsal uses real local Bun bundles and SQLite with
a process adapter. Host service policy, permissions and systemd activation need staging validation.
The central server and fleet agents do not run the coordinator. Only a fresh administrator session
may submit or cancel a request. Monitoring mode is sufficient. Demo cannot contact the socket.

Supported installations use Linux AMD64 or ARM64, Bun 1.3 or later, GNU tar, diff, systemd,
one application process on loopback port 3000, no separately running workers and one SQLite
database. Use identical database migrations, protocol 1 and stable forward releases with no
manual actions. Treat every migration, credential transition, worker upgrade and uncertain
downgrade path as manual. No unattended selection or installation policy is supported.

1. Prepare /opt/rackonte/releases with a verified release unpacked under its exact version and
   /opt/rackonte/current pointing to that directory. Use deploy/systemd/rackonte.service and
   /etc/rackonte/rackonte.env. Keep the service identity unprivileged. Set DATA_DIR to
   /var/lib/rackonte and DATABASE_PATH to /var/lib/rackonte/monitoring.sqlite. Remove stale
   MONITORING_VERSION and MONITORING_VERSION_FILE overrides. Confirm the running version.
2. Build independently with `bun run build:updater`. Install dist/rackonte-updater.js as
   /usr/local/lib/rackonte-updater.js owned by the operator. Install the supplied
   rackonte-updater.service separately. Create the rackonte-updater account and rackonte-control
   group. Give the app supplementary membership for socket access only. The updater owns the
   release tree and private state directory /var/lib/rackonte-updater. Allow the application
   read and traverse access to release files only. Provide the coordinator read access to the
   database directory, database, WAL and SHM files through scoped ACLs including default ACLs.
   Verify read access across restarts without making secrets world-readable. Treat the coordinator
   as a trusted database reader. Grant only start and stop of rackonte.service via local service
   policy. Do not grant general systemctl, sudo or Docker access. Use one coordinator per host.
3. Stage the signed release-catalog.json, matching native archive and independently trusted
   public.pem in /etc/rackonte/updater. Only the operator may write here. Review the exact release,
   runtime, free space, worker absence, protocol, schema and recovery path before writing
   approval.json. The following illustrates its fields. Replace the digest with the exact 64
   lowercase hexadecimal characters from the verified artifact. The approval is local operator
   policy in addition to the Ed25519 catalog signature.

```json
{
  "from": "0.1.1",
  "target": "0.1.2",
  "digest": "replace-with-verified-sha256",
  "migration": "0011_software_updates",
  "workers": false,
  "recovery": "unchanged-schema",
  "protocol": 1,
  "manualActions": false
}
```

4. Start the coordinator unit and check `systemctl status rackonte-updater.service`. Enable
   RACKONTE_UPDATER=enabled in the server environment and restart the server. Ensure the
   dashboard's trusted source advertises the same target and digest. In **Server** review the
   approved update, release notes, interruption and recovery limits. Confirm immediately or
   choose a future local time. The coordinator stores the absolute time, actor, immutable digest
   and version. The start window closes 15 minutes after that time. A missed window fails.
   Use **Cancel scheduled update** before preparation. Remove approval.json to revoke pending
   authorization. At execution the coordinator rechecks the administrator role and ban flag,
   approval, signature, digest, storage, migration journal and active jobs. The local coordinator
   can continue scheduled work when the dashboard is down. No session credentials are stored.
5. The coordinator prepares the release before stopping the service. It compares migrations,
   creates a private SQLite VACUUM INTO backup, reopens it and verifies integrity and schema.
   The backup is named with the request UUID and .sqlite suffix in coordinator state. Ordinary
   retention never deletes these files. Keep them through recovery and remove only after
   explicit operator review. Back up environment files and encryption keys separately.
   Activation uses an atomic symlink rename. Success requires expected health version,
   protocol, reachable database and unchanged schema. One compatible application recovery
   is attempted. Database restore is always manual.
6. If the dashboard is unavailable, inspect `journalctl -u rackonte-updater.service`,
   `journalctl -u rackonte.service`, the current symlink and the updates and transitions tables
   in /var/lib/rackonte-updater/history.db using a read-only SQLite client. Preserve these files.
   Unexpected termination during activation requires intervention. Stop the coordinator, verify
   the actual schema, backup and installed version, select the last compatible release manually,
   then verify readiness. An intervention record blocks new updates. Return to manual management
   until the incident is resolved. Preserve the journal before provisioning new coordinator state.
   Failed or recovered targets may leave staged directories. Inspect them before retrying.
7. To disable assistance, cancel any pending work, wait for terminal status, stop and disable
   rackonte-updater.service and remove RACKONTE_UPDATER from the server environment. Restart
   the application and verify monitoring. Upgrade the independent bundle only between operations.

### Notifications

Opt in through RACKONTE_UPDATE_DESTINATIONS (comma-separated enabled destination IDs) and
RACKONTE_UPDATE_EVENTS (comma-separated available, approaching, preparing, completed, failed,
recovering, recovered, intervention). Existing delivery policy applies. The application polls
once per minute and deduplicates by request or available version and destination. The approaching
window is one hour. Reconciliation covers up to 100 recent events, with a 24-hour lookback for
transitions. Messages can be delayed while the server is down. An external monitor is still
needed for a prolonged outage. The payload includes the target version, never a backup or key.
