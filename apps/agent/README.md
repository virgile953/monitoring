# Go monitoring agent

`apps/agent` is the supported monitoring agent. It is a static Go implementation that speaks the
same protocol v1 and reads the same `agent.json` format as the retired TypeScript agent, so it works
with existing servers, service units and fleet tooling. The optional `//go:build linux` collectors
read `/proc`, `/sys`, systemd and Docker sockets directly.

Current Go-agent version: **0.6.3**, published in the signed manifest as `stable` for
`linux/amd64` and `linux/arm64`. 0.6.3 carries the `monitoring_config.v1` capability,
centralized configuration snapshot/ack handling, and makes centralized desired collectors
authoritative for Docker and update collection unless blocked by an explicit local allowlist;
`speedtest-fallback` remains supported.

## Requirements and layout

- Go 1.23 or newer, Linux.
- No CGO, Node, Bun or shared workspace build is required.
- The implementation only targets `linux/amd64` and `linux/arm64`.
- The only external Go module is `github.com/gorilla/websocket`; it is pinned in `go.sum`.
- External speedtests require the `iperf3` binary (`apt install iperf3`) on the monitored host.
  The agent resolves it from `PATH` and reports a clear error when it is missing.

```text
cmd/monitoring-agent     entrypoint, signals, enrollment startup
internal/agent           WebSocket session, queues, scheduler, commands, latency plan
internal/collectors      Linux /proc and /sys collectors, Docker, systemd, apt
internal/config          agent.json compatibility and atomic persistence
internal/enrollment      POST /api/v1/agents/enroll
internal/latency         TCP, ICMP and Tailscale ping probes
internal/protocol        protocol v1 wire types and server-message validation
internal/shared          constants, backoff, UUIDs, interface classification
scripts/build.sh         static cross-builds and checksums
```

## Build

Local development binaries:

```bash
cd apps/agent
make build
# or
VERSION=0.7.0 ./scripts/build.sh
```

The build uses `CGO_ENABLED=0`, `GOOS=linux`, `-trimpath`, and writes:

```text
dist/monitoring-agent-go-0.7.0-linux-amd64
dist/monitoring-agent-go-0.7.0-linux-arm64
dist/SHA256SUMS
```

To produce the signed release served by the platform, run this from the repository root:

```bash
AGENT_SIGNING_PRIVATE_KEY=/path/to/agent-private.pem bun run agent:build
```

That workflow compiles both Go architectures through `scripts/build.sh`, copies them into
`artifacts/agent/` using the manifest naming convention, updates the Go entries to channel `stable`,
preserves historical releases already in `artifacts/agent/manifest.json`, and signs the full release
list with Ed25519. Publishing is then a matter of copying `artifacts/agent/` to the production
`AGENT_ARTIFACTS_DIR` and restarting the server so it syncs the manifest. Historical entries remain
in the manifest for verifiability; no retired TypeScript agent can be rebuilt from this tree.

## Test and static checks

```bash
cd apps/agent
go test ./...
go test -race ./...
go vet ./...
gofmt -l $(find . -name '*.go')   # expected: no output
make check                        # gofmt check, go vet, go test
```

The test suite covers protocol JSON mapping, config defaults/validation/atomic save, enrollment and
credential persistence against a local HTTP server, queue bounds and acknowledgement semantics,
collector parsers, TCP probes, and a full local WebSocket handshake with announce -> hello ->
telemetry -> ack -> command_result -> shutdown. The NFS regression test uses a fake mount table and
a statfs spy and asserts that no network mount is ever passed to statfs.

## Running

```bash
monitoring-agent-go --config /etc/monitoring-agent/agent.json
```

Configuration path precedence is identical to the legacy Bun agent:

1. `--config PATH` (also `--config=PATH` / `-config PATH`)
2. `AGENT_CONFIG`
3. `/etc/monitoring-agent/agent.json`

`--version` prints the Go agent version; `--help` prints usage. `--check-config` validates the
configuration file, prints a non-sensitive summary (including identity availability and local
restrictions) and exits without enrolling or starting collectors:

```bash
monitoring-agent-go --check-config --config /etc/monitoring-agent/agent.json
```

The process runs in the foreground, logs structured JSON to stdout/stderr, exits on `SIGTERM` or
`SIGINT`, sends a `shutdown` message when an authenticated session is active, and relies on the
service manager for restart. It opens no inbound socket.

## Configuration compatibility

The same JSON fields are accepted and persisted:

| Field                     | Behavior                                                                                                                                                                                       |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `serverUrl`               | WebSocket endpoint. Bare `ws(s)://host` becomes `/ws/agent`.                                                                                                                                   |
| `machineId`, `credential` | Persisted server identity; credential must be at least 20 chars.                                                                                                                               |
| `enrollmentToken`         | Used only when identity is absent, then removed from the saved file.                                                                                                                           |
| `dataDir`                 | Defaults to `/var/lib/monitoring-agent`; stores the separately persisted remote monitoring cache `monitoring-config-cache.json`.                                                               |
| `intervals`               | Milliseconds; validated bounds are 2 s..24 h for collectors and 5..60 s for heartbeat.                                                                                                         |
| `enabledCollectors`       | Missing means all; an explicit `[]` means none.                                                                                                                                                |
| `monitoredServices`       | Passed through for config compatibility; all systemd units are reported, as in the legacy Bun agent.                                                                                           |
| `accountingInterfaces`    | Accepted for compatibility; accounting is server-side.                                                                                                                                         |
| `dockerEnabled`           | Defaults true; local-mode baseline for Docker collection (provisioning writes false). Centralized desired collectors can enable Docker unless `localRestrictions.allowedCollectors` blocks it. |
| `updatesEnabled`          | Defaults true; local-mode baseline for apt package-update collection. Centralized desired collectors control it in managed mode unless blocked by an explicit allowlist.                       |
| `allowInsecureTls`        | Opt-in TLS certificate verification bypass for self-signed agent ingress.                                                                                                                      |
| `bufferLimit`             | Bounded telemetry queue length, 30..20,000 (default 720).                                                                                                                                      |
| `logLevel`                | `debug`, `info`, `warn`, `error` (default `info`).                                                                                                                                             |

Configuration is written atomically through a same-directory temporary file, mode `0600`, and the
parent directory is created mode `0700`. The Go `MarshalJSON` preserves the difference between a
missing `enabledCollectors` field and an explicit empty array, which plain `omitempty` would erase.

Enrollment calls:

```text
POST {httpBase}/api/v1/agents/enroll
```

with `token`, optional `machineId`, hostname, OS/kernel/arch, `agentVersion`, `protocolVersion: 1`,
a compact hardware summary and `bootId: null`. The returned `machineId`/`credential` are saved to
the same path before the WebSocket starts. An enrollment response `config` is ignored, matching the
legacy Bun agent; the agent applies `hello_ok`/`config` messages when the server sends them. The
current server sends legacy `config: {}` plus an optional `monitoringConfig` snapshot to agents
advertising `monitoring_config.v1`. Accepted managed snapshots are persisted separately in
`<dataDir>/monitoring-config-cache.json` and acknowledged with `config_applied`; local
`agent.json` is never rewritten and `localRestrictions` remain authoritative. See
[`docs/agent-configuration.md`](../../docs/agent-configuration.md).

## Protocol parity

Implemented agent messages:

`announce` (including the optional `monitoring_config.v1` capability), `heartbeat`,
`telemetry_batch`, `inventory`, `containers`, `services`, `updates`, `collector_status`,
`processes`, `command_result`, `latency_report`, `speedtest_progress`, `config_applied`, `shutdown`.

Implemented server messages:

`hello_ok`, `ack`, `config`, `error`, `revoked`, `command`, `latency_plan`.

`telemetry` (single) is represented in the protocol package for completeness, but neither agent
implementation emits it: queued snapshot sequences can predate a re-announcement, and the server's
top-level `lastSeq` check would discard a single `telemetry` message in that case. Batches carry no
top-level sequence and are the correct transport for buffered samples. Batch items are still
sequence-numbered for idempotent storage.

Batches contain at most 120 snapshots and the encoded message is kept under 80% of the 512 KiB
protocol limit, with an absolute 512 KiB send guard. The queue is bounded by `bufferLimit`; overflow
drops the oldest sample and logs the count.

Identity and ordering:

- `bootId` is read from `/proc/sys/kernel/random/boot_id`.
- `sessionId` is a random UUID generated once per process start.
- Sequence allocation and enqueue are serialized for top-level messages, because the server drops
  sequences that do not increase.
- One telemetry batch is outstanding at a time. It is removed from the queue only when the server
  acknowledges that batch's last sequence. Heartbeat/inventory acknowledgements do not advance it.
- A 15-second telemetry acknowledgement timeout closes the socket so the same queued samples can be
  resent after reconnect. The server deduplicates `(machine, session, sequence)`, so a lost ack does
  not create duplicate history.
- `hello_ok` triggers cached inventory/status/containers/services/updates/process data, queued
  telemetry and queued latency reports, then normal operation resumes.

Reconnect uses exponential backoff with symmetric jitter: 1 s base, 60 s cap. The attempt counter
resets after `hello_ok`. Close code `4003`, a fatal `error`, or `revoked` stops the agent; other
disconnects reconnect. The agent does not reconnect after `SIGTERM`/`SIGINT`.

## Collector parity

| Collector            | Source                                                 | Notes                                                                                                              |
| -------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `cpu`                | `/proc/stat`, `/proc/loadavg`, `/proc/cpuinfo`         | Aggregate and per-core deltas, load, average MHz, physical/logical cores, max temperature injected into snapshots. |
| `memory`             | `/proc/meminfo`                                        | Total/used/available/cached/buffers and swap; missing optional values are null.                                    |
| `filesystem`         | `/proc/self/mounts` + statfs                           | Local filesystems only; see NFS section.                                                                           |
| `diskio`             | `/proc/diskstats` + `/sys/block`                       | Whole devices only, cumulative counters and rates/utilization/latency.                                             |
| `network`            | `/proc/net/dev` + netlink addresses + sysfs            | Counters, rates, link state, speed, addresses, classifications.                                                    |
| `system` inventory   | os-release, `/proc`, hostname                          | Distribution/version, kernel, normalized arch, boot time, timezone best effort, process count.                     |
| `hardware` inventory | cpuinfo, meminfo, DMI, `/sys/block`, hwmon, DRM/NVIDIA | CPU, memory, board/BIOS, storage, GPU inventory, thermal labels, virtualization.                                   |
| `systemd`            | `systemctl list-units`                                 | All service units; bounded 512 (protocol maximum); unit-file/change metadata stays null as before.                 |
| `docker`             | Docker Unix socket API v1.44                           | List + per-running-container stats, CPU/memory/network/block/health. Optional.                                     |
| `updates`            | `apt-get -s upgrade`                                   | Debian/Ubuntu only; pending/security counts and reboot-required; null counts when unavailable.                     |
| `temperature`        | `/sys/class/hwmon`                                     | Celsius inputs, range-filtered; labels fall back to chip name.                                                     |
| `tailscale`          | `tailscale status --json`                              | Backend state, node identity, addresses, relay/direct self state, peer reachability.                               |
| `gpu`                | `nvidia-smi`                                           | NVIDIA utilization, memory, temperature, power; unavailable without the tool.                                      |
| `processes`          | `/proc/<pid>/stat`, `/proc/<pid>/exe`                  | Top 80 by CPU + top 80 by RSS, max 160; CPU-lazy 30 s EMA; PID reuse keyed by start ticks.                         |

Collectors return null/absent values rather than fabricated zeros where the protocol permits it.
A failed collector keeps its last good cached data but is marked unavailable with a bounded error.

### Process privacy

The process collector reads only `/proc/<pid>/stat` and resolves `/proc/<pid>/exe` to its basename.
It never opens `/proc/<pid>/cmdline` or `/proc/<pid>/environ` and never transmits arguments or
environment variables. If the executable link is unreadable it falls back to the kernel comm name.
A test writes fake cmdline/environ files and asserts they do not appear in the serialized report.

## NFS / NAS hang resilience

This is a primary design requirement. The legacy Bun collector previously called statfs on an offline hard
NFS4 export, entered uninterruptible sleep, and stopped sending heartbeats. The Go agent is layered
so that cannot stop the heartbeat/WebSocket path:

1. **Mount table first.** Filesystem collection reads `/proc/self/mounts` and parses device,
   mountpoint and fstype. Filtering happens before any stat call.
2. **Network filesystems are never statfs'd.** At minimum: `nfs`, `nfs4`, `cifs`, `smb3`, `smbfs`,
   `fuse.sshfs`. The Go list also covers `sshfs`, `fuse.rclone`, `rclone`, `glusterfs`, `ceph`,
   `cephfs`, `lustre`, `gpfs`, `afs`, `9p`, `virtiofs`, `davfs`, `davfs2`, `fuse.davfs2`,
   `fuse.smbnetfs`, `fuse.s3fs`, `fuse.gcsfuse`, `fuse.goofys`, `fuse.juicefs`, `fuse.ceph`,
   `fuse.glusterfs`, `beegfs`, `ncpfs`, `ocfs2`, `gfs`, `gfs2`, `orangefs`, `pvfs2`.
   These mounts are omitted from telemetry; they are not reported as zero or unavailable capacity.
3. **Pseudo/loop/autofs mounts are also skipped**, including tmpfs, overlay, squashfs, proc/sysfs,
   devtmpfs, cgroup, autofs, `/snap/*`, `/var/lib/docker/*`, and `/dev/loop*` devices. All `fuse.*`
   types except local `fuse.mergerfs` are skipped conservatively.
4. **Per-mount deadline.** Even a local statfs runs in a goroutine with a 3-second timeout; the
   collector loop can never wait forever on one mount.
5. **Collector isolation.** Every collector has its own scheduler goroutine and a hard collector
   deadline. Heartbeat (10 s), the WebSocket read loop, command dispatch and latency scheduling run
   on separate goroutines and never execute a collector inline. A collector that somehow remains
   blocked can leak that one goroutine, but heartbeats continue.
6. **External commands and HTTP are context-bounded**: systemctl 25 s, apt 45/60 s, Docker requests
   3–5 s with a 30 s collector bound, tailscale 8/15 s, nvidia-smi 3–5 s, ICMP 8 s, Tailscale ping
   10 s, TCP 2 s per attempt.
7. **Regression test.** `internal/collectors/filesystems_test.go` supplies an NFS4 hard mount plus
   CIFS/SMB/SSHFS/autofs mounts, a statfs spy and a local root; it asserts the network paths are
   never visited. A separate test proves the per-mount timeout returns promptly.

Operational consequence: NAS/NFS capacity is intentionally absent from the dashboard. Monitoring an
NFS export would require a separate non-blocking design (for example a privileged helper that can be
killed), not a statfs call from the agent.

## Commands

| Command              | Result                                                                                                                                                           |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `refresh_inventory`  | Recollect hardware + system inventory, send `inventory`.                                                                                                         |
| `refresh_collectors` | Send `collector_status`; result contains collector count.                                                                                                        |
| `refresh_services`   | Recollect systemd units, send `services`.                                                                                                                        |
| `refresh_containers` | Recollect Docker containers, send `containers`; reports `dockerEnabled`.                                                                                         |
| `refresh_updates`    | Recollect apt status, optionally send `updates`.                                                                                                                 |
| `latency_refresh`    | Force up to 16 due latency targets; result contains target count.                                                                                                |
| `speedtest_start`    | Run TCP latency plus external iperf3 selection, port/server fallback, download/upload (or legacy HTTP phases); emits `speedtest_progress` and a terminal result. |
| `speedtest_probe`    | TCP reachability probe for registry connectivity tests from this agent.                                                                                          |
| `speedtest_cancel`   | Cancel the matching active speedtest by `testId`.                                                                                                                |

At most four commands run concurrently; duplicate request ids are ignored while in flight; expired
deadlines get an explicit failed `command_result`. Command work is asynchronous and bounded by the
server deadline (capped at 60 s, 420 s for speedtests and 30 s for connectivity probes), so the WebSocket reader stays responsive.

Speedtest work runs on its own goroutine and its own context, so it never blocks heartbeat, collector
or other command loops. The default mode validates an external iperf3 host/port, runs TCP
connection-establishment probes, then `iperf3 -R` download and upload at `-i 1`, streaming one
progress event per interval line. It enforces a 5–420 s total timeout, kills the whole iperf3
process group on cancellation or timeout, and retries once without `--forceflush` for old iperf3
builds. The legacy `http` mode still accepts absolute `http(s)` ticket URLs and the previous byte
caps. The agent refuses to run two speedtests at once and advertises the `speedtest` and
`speedtest-fallback` capabilities only in builds that contain this code. See [`docs/speedtest.md`](../../docs/speedtest.md) for targets,
provider ports and caveats.

## Latency parity

The agent applies `latency_plan` revisions (up to 64 targets), honors `intervalSeconds` and
`offsetSeconds`, preserves an existing target's next-due time across plan revisions, and runs at most
three due targets every 5 seconds (16 for an explicit refresh). Reports carry:

`targetMachineId`, `transport`, `method`, `address`, `observedAt`, `minRttMs`, `avgRttMs`,
`maxRttMs`, `jitterMs`, `packetLossPct`, `probeCount`, `successCount`, `reachable`,
`directConnection`, `relayed`, `error`.

- TCP: three connection-establishment attempts, 2 s each.
- ICMP: `ping -n -c 3 -W 1`; requires the `ping` binary.
- Tailscale: `tailscale ping --c 3`; parses RTT and `via DERP` versus direct path.

Unsupported tools/methods produce an explicit error with null RTT where no measurement exists.

## Remaining differences and limitations

- **Release identity:** the Go agent reports `0.7.0`, advertises `monitoring_config.v1` and `speedtest-fallback` and is
  published in the signed manifest as `stable`; `latestCompatible` selects it over the historical
  Bun `0.3.0` release, which remains in the manifest for verifiability.
- **Disk field mapping correction:** the legacy Bun collector reads `reads completed` as sectors
  and `writes completed` as sectors; the Go collector uses the correct Linux diskstats fields
  (sectors read/written, completed operations, I/O time). Counter/rate semantics are intentionally
  corrected, so historical disk values from the two implementations are not numerically identical.
- **Timezone:** best-effort from `TZ`, `/etc/timezone`, or the `/etc/localtime` symlink. A host with a
  copied localtime file and no `TZ`/`/etc/timezone` may report null rather than a guessed zone.
- **Process CPU:** assumes Linux `USER_HZ=100` for start-time conversion (the normal value on both
  supported architectures); percentages use the same top-style definition (100% = one core) and
  30-second EMA as the legacy Bun agent.
- **Docker:** Unix sockets only (`DOCKER_SOCKET` or `unix://` `DOCKER_HOST`). TCP/TLS Docker
  endpoints are not implemented. A read-only socket is not truly read-only; deploy access only
  through a narrowly scoped proxy, as the repository security documentation already requires.
- **Package updates:** apt only. RPM/dnf/apk and other package managers report unavailable rather
  than zero. `updatesEnabled` controls OS package updates, not agent self-updates.
- **Hardware gaps:** memory module details and SMART health remain unavailable; this matches the
  legacy Bun agent's behavior and avoids extra privileges.
- **`dataDir` is accepted but unused** by the runtime, as in the legacy Bun implementation.
- **`monitoredServices`/`accountingInterfaces`** are loaded and forwarded through live config but do
  not filter locally: all services are reported; accounting is server-side.
- **Signals:** the Go runtime uses SIGTERM/SIGINT; there is no Bun-specific signal handling or
  `Bun.sleep` shutdown sequence.
- **No third-party protocol Zods:** server-message validation is implemented in Go and deliberately
  checks the protocol bounds used by this agent. It is not a general-purpose schema validator.
- **Platform:** Linux only, because collectors are `/proc`/`/sys`, `syscall.Statfs`, systemd, Docker
  Unix sockets and apt. Non-Linux builds are not supported.

## Security notes

The agent is designed for the `monitoring-agent` service account and hardening used by earlier
releases: no inbound listener, no privileged capabilities, config `0600`/directory `0700`,
outbound WebSocket/HTTP only. In local ownership, optional collectors can be disabled with `enabledCollectors`,
`dockerEnabled` or `updatesEnabled`; in centralized mode use `enabledCollectors` and, when a
local opt-out is required, `localRestrictions.allowedCollectors`. Docker socket access should use an endpoint-restricted proxy. The
agent never stores or logs credentials/tokens; `allowInsecureTls` is an explicit opt-in.
