# Migrating from the TypeScript agent

The TypeScript agent shipped in releases `0.1.0`–`0.3.0` is retired. This repository now contains
one supported agent implementation: the static Go binary in [`apps/agent`](../apps/agent). Existing
servers keep the historical `legacy` and `stable` release entries in the signed manifest so old
installations remain identifiable and verifiable, but no TypeScript source is maintained here.

## Identify a legacy installation

A host runs the TypeScript agent when any of the following is true:

- `monitoring-agent --version` (or the installed binary) reports `0.3.0` or older.
- The service executable is a self-contained Bun binary, typically several tens of megabytes
  (the Go binary is a few megabytes and `file` reports a static ELF executable).
- The dashboard machine detail shows an agent version `<= 0.3.0` and no `speedtest-fallback`
  capability.

The Go binary keeps the service name, configuration path, executable name and protocol v1, so a
migration does not require re-enrolling the machine or changing the systemd unit.

## Compatibility guarantees

- **Machine identity:** `machineId` and `credential` in `/etc/monitoring-agent/agent.json` are read
  unchanged. The server keeps the same machine row and all historical metrics.
- **Configuration:** both runtimes read the same JSON keys (`serverUrl`, `intervals`,
  `enabledCollectors`, `monitoredServices`, `accountingInterfaces`, `dockerEnabled`,
  `updatesEnabled`, `allowInsecureTls`, `bufferLimit`, `logLevel`). `dataDir` is accepted and
  stores the separate centralized monitoring cache. The legacy `dockerEnabled`/`updatesEnabled`
  booleans are local-mode baselines; centralized `enabledCollectors` can enable those collectors
  unless `localRestrictions.allowedCollectors` explicitly excludes them.
- **Protocol:** protocol v1 message types and field names are unchanged. The server continues to
  accept telemetry from 0.3.0 agents, and historical release verification is untouched.
- **Service unit:** `deploy/systemd/monitoring-agent.service` starts
  `/usr/local/bin/monitoring-agent`; replacing that file is sufficient.
- **Not preserved:** the in-memory telemetry buffer (up to `bufferLimit` samples) is lost when the
  process restarts. The Go agent starts with an empty buffer.

## Recommended migration procedure

1. **Verify a recent backup and confirm the machine is approved** in the dashboard.
2. **Record the current identity** (redact secrets before sharing it):

   ```bash
   sudo jq '{machineId, serverUrl, intervals}' /etc/monitoring-agent/agent.json
   sudo systemctl status monitoring-agent
   ```

3. **Download the signed Go artifact** for the host architecture from the release manifest, or copy
   it from `artifacts/agent/` after `bun run agent:build`. Verify its SHA-256 checksum against
   `manifest.json` before installing.
4. **Install the binary** next to the old one and keep a rollback copy:

   ```bash
   sudo systemctl stop monitoring-agent
   sudo cp /usr/local/bin/monitoring-agent /usr/local/bin/monitoring-agent-0.3.0
   sudo install -m 0755 monitoring-agent-0.6.3-linux-amd64 /usr/local/bin/monitoring-agent
   sudo systemctl start monitoring-agent
   ```

5. **Verify reconnection:** the dashboard should show the machine online with the new agent version,
   a fresh heartbeat, and telemetry arriving. The machine ID must not change.
6. **Check the journal** for enrollment or protocol errors:

   ```bash
   journalctl -u monitoring-agent -n 100 --no-pager
   ```

## Rollback

If the Go agent cannot connect:

```bash
sudo systemctl stop monitoring-agent
sudo install -m 0755 /usr/local/bin/monitoring-agent-0.3.0 /usr/local/bin/monitoring-agent
sudo systemctl start monitoring-agent
```

The server still accepts the old protocol, and the machine credential was never rotated by the
upgrade. Keep the old binary until the new agent has reported telemetry for at least one full
collection interval.

## Recovery and limitations

- If the credential was rotated or the machine was recovered during migration, re-enroll with a new
  single-use token from **Agent deployments → Manual**; historical metrics stay attached to the same
  machine only when the machine row is reused.
- The Go agent does not reproduce Bun-specific shutdown behavior or `dataDir` queue persistence
  (neither runtime persisted its buffer to disk).
- Disk I/O values differ from 0.3.0 because the Go collector reads the correct Linux `diskstats`
  fields (sectors read/written and completed operations) instead of interpreting completion counts
  as sectors. Historical and new samples therefore use different units at that boundary; see
  [`apps/agent/README.md`](../apps/agent/README.md).
- Downgrading the server is not supported. Restore a database backup instead.
