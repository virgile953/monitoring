# Architecture

## Process model

Two listeners run from one Bun process:

| Listener           |          Default | Purpose                                                                                 |
| ------------------ | ---------------: | --------------------------------------------------------------------------------------- |
| Application        | `127.0.0.1:3000` | React frontend, `/api/v1`, Better Auth, `/ws/dashboard`                                 |
| Agent ingress      | `127.0.0.1:3001` | authenticated enrollment proxy, `/ws/agent`, legacy one-time `/speedtest/*` transfers   |
| Speedtest registry |           SQLite | persistent external iperf3 servers, global settings, per-machine defaults and snapshots |

The dashboard listener never accepts agent sockets and the agent listener serves no dashboard
assets. A reverse proxy maps them to separate hostnames; Tailscale ACLs can restrict agent ingress
to machines tagged as monitored. `apps/server/src/provisioner.ts` is a second, optional process
that shares SQLite and the enrollment service but has no HTTP listener. It is the only component
that opens SSH connections.

The monitoring host runs the same agent as every other machine; there is no special local-only
telemetry path.

### Agent runtime

`apps/agent` is the supported agent runtime. It is a protocol-compatible Go implementation of the
original TypeScript agent, is built as a static Linux binary for `amd64` and `arm64`, speaks protocol
v1, and reads the same `agent.json` format. The signed release manifest marks the Go agent
(`0.6.0`) `stable`; `0.6.0` adds the `speedtest-fallback` capability for automatic port/server
fallback.

Collectors run in independent goroutines with hard deadlines, and filesystem collection filters
`/proc/self/mounts` before statfs, skipping NFS/CIFS/SMB/FUSE-remote mounts. This keeps heartbeat and
WebSocket handling alive when a NAS mount is unavailable; see
[`apps/agent/README.md`](../apps/agent/README.md) for parity and remaining differences.

`deploy/systemd/monitoring-agent.service` starts whichever signed binary is installed at
`/usr/local/bin/monitoring-agent`, so hosts that previously ran the TypeScript agent keep the same
unit and configuration file after migrating.

## Data flow

```text
Linux /proc /sys / sysfs ──► collectors ──► agent buffers ──► WSS /ws/agent
                                                            │
                 enrollment, authentication, sequence dedupe │
                                                            ▼
                                      TelemetryService ──► SQLite (WAL)
                                                            │
                rollups, retention, availability, alerts     ├──► /ws/dashboard
                network delta accounting                     └──► REST history/overview
```

- Agents always connect outbound. They expose no listener.
- Machine credentials are independent from dashboard sessions and cannot call admin APIs.
- The server uses receipt time for connectivity and the observation time for history. Late samples
  are stored but cannot overwrite newer live state.
- Telemetry is buffered in a bounded agent queue and acknowledged over the socket. Sequence numbers
  and a unique `(machine, session, sequence)` constraint make retries idempotent.
- Process lists travel as a separate bounded report rather than widening every telemetry snapshot.
  The agent reads `/proc/<pid>/stat` and resolves an executable basename only; command-line
  arguments and environment variables are never read or transmitted. Reports update an in-memory live
  snapshot, the durable JSON snapshot is throttled, and one-minute history keeps the busiest and
  largest processes. PID reuse is disambiguated by process start time.

## Shared protocol

`packages/protocol` contains versioned Zod schemas for agent→server, server→agent, dashboard
messages and DTOs. `PROTOCOL_VERSION` is 1. Incompatible agents receive a fatal
`protocol_mismatch` error; they do not get silently degraded.

Cross-language behaviour is pinned by checked-in server fixtures plus agent messages serialized
from the real Go structs; `bun run test:protocol` validates both directions. Message semantics,
units and evolution rules are in [agent-protocol.md](agent-protocol.md); the supported-version
policy is in [agent-compatibility.md](agent-compatibility.md).

Agent announcement carries the persistent machine ID, hostname, versions, boot/session IDs, OS,
architecture, collectors, interfaces, optional Tailscale information and a capability list
(`commands`, `latency`, `speedtest`, `speedtest-fallback`, `wol-relay`). Capabilities describe
optional support and never replace server-side authorization. The server rejects an announcement
whose machine ID does not match the authenticated credential.

## Machine identity

- The machine ID is a server-generated UUID stored in `/etc/monitoring-agent/agent.json` and in the
  agent data directory. Hostname, IP and MAC are descriptive only.
- The boot ID comes from `/proc/sys/kernel/random/boot_id`; the session ID is fresh per agent start.
- Rebooting changes the boot ID; restarting the agent changes the session ID. Both are recorded and
  visible in availability events.
- Re-enrollment with a recovery token rotates the machine credential while keeping the identity.
- A duplicate persistent identity connecting with a different credential is rejected explicitly
  instead of silently merging machines.

## Database

Drizzle ORM over `bun:sqlite`, with WAL, foreign keys, a 5 second busy timeout and prepared
statements. Timestamps are integer epoch milliseconds (Better Auth tables use Date for compatibility).

Main groups:

- Identity and inventory: `machines`, `machine_credentials`, `enrollment_tokens`,
  `machine_inventory`, `machine_collectors`, `agent_sessions`, `availability_events`.
- Telemetry: grouped `telemetry_snapshots` rows (one row per observation, not one row per scalar),
  `filesystem_samples`, `disk_io_samples`, `network_interface_samples`, `network_interfaces`,
  `network_state`, `telemetry_rollups`.
- Processes: `process_states` for the latest bounded live list and `process_samples` for one-minute
  per-process CPU/memory history. History is limited to a bounded CPU/memory top set, not every PID.
- Accounting: `network_usage_hourly`, `network_usage_daily`, `provider_quota_groups`,
  `provider_quota_members`.
- Monitoring: `containers`, `services`, `synthetic_monitors`, `monitor_checks`.
- Response: `alert_rules`, `incidents`, `incident_events`, `notification_destinations`,
  `notification_jobs`, `notification_logs`.
- Management: `provisioning_jobs`, `ssh_host_keys`, `agent_releases`, `audit_events`,
  `app_settings`, `backups`.

Telemetry uses wide rows with min/max/avg/last/count rollups. Cumulative network counters are never
averaged; deltas are attributed to hourly UTC buckets using elapsed time. A boot/session change, a
counter decrease or a long gap resets state and marks the affected usage incomplete instead of
fabricating a traffic spike.

Raw 5-second rows are deleted only after the 1-minute rollup watermark covers their cutoff, and each
higher resolution follows the same rule. Daily usage and daily rollups are retained indefinitely by
default.

## Background jobs

- Availability tick (5 s): receipt-time thresholds and maintenance windows.
- Alert evaluation (15 s), notification delivery (5 s), synthetic monitors (5 s).
- Aggregation (60 s): 1m from raw, then 15m, 1h, 1d; restart-safe watermarks.
- Retention (hourly): rollup-gated deletion, checkpoint and incremental vacuum.
- Backups: scheduled verified `VACUUM INTO` snapshots.
- Provisioning worker: leases one persistent job at a time, renews a lease, recovers stale running
  jobs and is cancellable between steps.

## Frontend

React 19 with TanStack Router, Query, Table and Charts, plus official shadcn/ui components. The
dashboard receives an authoritative snapshot after each WebSocket reconnect, then applies incremental
events. Historical queries use a resolution chosen from the requested range. Live samples are kept in
bounded per-machine rings and rendered only by subscribed components. History responses bucket every
series onto one shared timeline and insert null points for missing runs of three or more buckets, so
charts show a line break for an unavailable period instead of joining across it. Missing samples are
gaps, never zeroes. Leading and trailing absence is not invented. The machine Processes tab polls a
bounded latest-process snapshot and loads one-minute
per-process history on demand; it deliberately does not broadcast the full process list to every
dashboard client. Chart x-axis labels use the browser's local timezone to match tooltips, percentage
charts use an explicit 0-100 domain instead of autoscaling microscopic changes, percent values are
rounded to two decimals, and the y-axis gutter is reserved so labels do not clip.

## Demonstration execution model

Demonstration mode runs a real server against an isolated `.demo/` database and synthetic machines.
Read-only dashboard behaviour is fully available, as are local-only mutations: authentication,
preferences, incident and alert bookkeeping, local inventory metadata, quotas and local database
backups. HTTP mutations are denied by default unless the path is on that explicit local-only list,
so a newly added route cannot silently become available in a demonstration.

HTTP filtering alone is not the security boundary. Every external side effect checks the
demonstration flag immediately before executing: agent commands and dispatch, SSH provisioning and
host scans, the privileged provisioning worker, machine operations, Wake-on-LAN, speedtests and
connectivity probes, synthetic monitor checks, notification tests and delivery, enrollment, and
rollouts. The agent ingress listener refuses agent WebSocket sessions and speedtest transfer paths.
The simulator seeds machines through a dedicated simulated-enrollment path that is unavailable to
the public enrollment route and only works while the simulator is enabled.

## Deliberate non-goals

No PostgreSQL, Redis, Kubernetes, Next.js, Cloudflare-specific services, microservices, container
execution, interactive shells or arbitrary remote command API are used.

## Management actions and fleet updates

The browser never holds SSH credentials and the HTTP process never executes SSH. An administrator
configures a management target (host, port, account, credential reference, network) and separately
approves its host fingerprint. A typed action registry defines the only commands the isolated
provisioning worker may run. Service and container targets must also exist in the machine-specific
authorization table; backups must reference an allowlisted root-owned systemd unit/timer. Risky
actions create a short-lived maintenance suppression so their own restart/disconnect does not raise
an availability incident.

Agent updates require a signed, checksum-verified release compatible with the machine architecture and
protocol. The worker preserves a previous binary, installs atomically, verifies a new authenticated
session and telemetry, and fall back to the previous binary if verification fails. Explicit rollback
uses a retained signed release plus the same verification path. Fleet rollouts are sequential,
canary-first, defer offline machines, stop on failure and persist job/rollout state.

## Distributed latency

Agents may receive an approved latency plan containing directional source/target pairs. Each target
is a literal address that belongs to the target machine inventory, with an allowed transport
(tailscale, LAN, private, public) and method (ICMP, TCP or Tailscale ping). The source probes on a
configurable interval with bounded offset/jitter, reports RTT min/avg/max, jitter, loss and
path information, and never receives credentials for another agent. The server deduplicates raw
observations, keeps the newest current cell, rolls data up to 5m/1h/1d, and renders a directional
matrix. Missing/stale pairs are shown as such rather than fabricated as healthy.
