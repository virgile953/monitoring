# Speedtests

## Overview

A speedtest is started from a machine's **Speedtest** tab by an administrator. The selected **source
machine's Go agent** runs the test, never the browser. External [iperf3](https://iperf.fr/) over
**TCP** is the default provider; the original self-hosted **internal HTTP** transfer remains
available as an alternative for the agent ↔ monitoring-server path.

Configuration lives in the database and is read for every newly requested test:

- **Settings → Speedtests → General configuration**
- **Settings → Speedtests → Server and port selection**
- **Settings → Speedtests → External server registry**
- **Settings → Speedtests → Resource limits and safety**

Global settings, optional per-machine overrides and explicit per-test overrides are resolved in that
order. Built-in defaults are the last fallback. Safety limits always win.

## Defaults

| Setting                       | Default                  |
| ----------------------------- | ------------------------ |
| Provider                      | External iPerf3          |
| Transport                     | TCP                      |
| Server selection              | Automatic (balanced)     |
| Preferred region              | France                   |
| Direction                     | Download and upload      |
| Download / upload             | 10 s / 10 s              |
| Warm-up                       | 2 s                      |
| Parallel streams              | 4                        |
| Reporting interval            | 500 ms                   |
| IP version                    | Automatic                |
| Network interface             | Automatic                |
| Connection timeout            | 3000 ms                  |
| Port strategy                 | Randomized               |
| Retry on busy/refused/timeout | Enabled for each         |
| Max port attempts/server      | 10                       |
| Retry delay                   | 250–1000 ms, jittered    |
| Server fallback               | Enabled, up to 3 servers |
| Selection deadline            | 45 s                     |
| Max duration / streams        | 30 s / 16                |
| Max estimated traffic         | 400 GiB per test         |
| Daily traffic budget          | Not enforced             |
| Max concurrent tests          | 2                        |
| Cooldown                      | 0 s                      |
| High-bandwidth warning        | Above 50 GiB             |

UDP is only offered as an explicit transport. It requires a configured maximum aggregate bitrate,
is always rate-limited, and never runs at line rate or by default. iperf3 transports are separate
from the provider: `external-iperf3` and `internal-http` are providers, `tcp` and `udp` are
transports.

## External server registry

The registry is persistent and admin-managed. Factory entries (all `external-iperf3`, TCP) are:

| Priority | Name                | Hostname                             | Ports     | Capacity | Country | Region            |
| -------: | ------------------- | ------------------------------------ | --------- | -------: | ------- | ----------------- |
|       10 | Moji                | `iperf3.moji.fr`                     | 5200-5240 | 100 Gbps | FR      | Paris region      |
|       20 | Scaleway IPv4       | `ping.online.net`                    | 5200-5209 | 100 Gbps | FR      | Vitry-sur-Seine   |
|       30 | Scaleway IPv6       | `ping6.online.net`                   | 5200-5209 | 100 Gbps | FR      | Vitry-sur-Seine   |
|       40 | MilkyWan            | `speedtest.milkywan.fr`              | 9200-9240 |  40 Gbps | FR      | Croissy-Beaubourg |
|       50 | Sapinet             | `perf1.moji1.sapi.net`               | 5200-5209 |  40 Gbps | FR      | Nanterre          |
|       60 | wilhelm.tel         | `speedtest.wtnet.de`                 | 5200-5209 |  40 Gbps | DE      | Norderstedt       |
|       70 | Fiberby             | `speed2.fiberby.dk`                  | 9201-9240 |  25 Gbps | DK      | Copenhagen        |
|       80 | Bouygues Telecom    | `bouygues.testdebit.info`            | 9200-9240 |  10 Gbps | FR      | Paris             |
|       90 | OVHcloud Roubaix    | `lil1-rbx.speedtest.network.ovh.net` | 5201      |  Unknown | FR      | Roubaix           |
|      100 | OVHcloud Gravelines | `lil2-gra.speedtest.network.ovh.net` | 5201      |  Unknown | FR      | Gravelines        |
|      110 | OVHcloud Erith      | `lon1-eri.speedtest.network.ovh.net` | 5201      |  Unknown | GB      | Erith             |

Advertised capacity is informational, not a reservation or a guarantee. IPv6 is marked only on the
dedicated Scaleway IPv6 entry; UDP and extra directions are not assumed. Unknown duration, stream or
bitrate restrictions stay `null` in the database and are bounded by the global safety limits.

Registry entries can be added, edited, duplicated, deleted, enabled/disabled, reordered by
drag/drop or arrows, probed from a selected agent, and inspected for recent results. Seeding is
idempotent: deleted built-ins are **not** recreated at startup. **Restore built-ins** recreates only
missing factory entries and never overwrites admin edits. **Reset registry** restores the factory
list after explicit confirmation and leaves historical snapshots intact.

Every entry stores: stable id, name, provider, hostname/IP, port expression, transports, country,
city/region, advertised bandwidth, IP versions, directions, maximum duration, maximum streams,
maximum bitrate, priority, enabled flag, public/trusted-private classification, documentation URL,
notes and timestamps.

## Port expressions

The shared parser accepts single ports, comma lists, inclusive ranges and whitespace:

```text
5200-5209, 5215     -> 11 ports
5202,5207,5204-5209 -> 9 ports after deduplication
```

Overlaps are deduplicated, the original expression is preserved, and the expanded list is validated
against the configurable maximum expanded port count (128 by default). Invalid syntax, reversed
ranges, empty entries and ports outside 1–65535 are rejected in the backend, the UI live preview and
the Go agent. The launch dialog shows the valid port count before starting.

## Selection and fallback

The backend validates and orders eligible registry servers using priority, advertised capacity,
machine interface speed, preferred region, prior successes, recent failures/busy responses, IP
version, transport, direction and private-target policy. Strategies are automatic (default),
manual, highest advertised capacity, lowest measured latency and last successful server.

The backend sends the complete ordered candidate list, validated port arrays and retry policy in one
command. The Go agent then:

1. Resolves each hostname once and verifies the resolved address against private/reserved ranges
   (DNS rebinding protection).
2. Orders ports with the configured strategy: randomized (default), sequential, round-robin or
   last-successful-first.
3. Runs no simultaneous attempts and never repeats a port in one pass.
4. Performs a bounded TCP preflight, then an actual iperf3 negotiation. A successful TCP connect
   does **not** prove iperf3 is available.
5. Retries another port on `SERVER_BUSY`, `CONNECTION_REFUSED` or `CONNECTION_TIMEOUT` while
   attempts remain, using bounded jittered delays.
6. Moves to the next eligible server after exhausting the port attempts, within the overall
   selection deadline and server limit.
7. Stops immediately on cancellation. No server switch happens after measurement traffic starts.

The live protocol carries the selected server, current port, attempt/max attempts, prior attempts
and reasons, server fallback events, selection time, endpoint and current phase. The dashboard shows
“Finding an available server…” plus an expandable attempt log such as `5204 Busy`, `5218 Busy`,
`5231 Connected`. A busy port is not final while retries remain.

## Error classification

Structured codes are persisted and shown in the UI:

`SERVER_BUSY`, `CONNECTION_REFUSED`, `CONNECTION_TIMEOUT`, `HOST_UNREACHABLE`, `DNS_FAILURE`,
`PROTOCOL_MISMATCH`, `AUTHENTICATION_REQUIRED`, `SERVER_REJECTED_PARAMETERS`,
`IPERF3_NOT_INSTALLED`, `UNSUPPORTED_IPERF3_VERSION`, `INVALID_CONFIGURATION`,
`TRAFFIC_LIMIT_REACHED`, `CANCELLED`, `TEST_TIMEOUT`, `UNKNOWN_ERROR`.

Busy, refused and timed-out connections are retryable on a port; server-level failures can trigger
a server fallback. Authentication, unsupported versions, invalid configuration, traffic limits and
cancellation are terminal. Retries never repeat a test after traffic has flowed. stderr and JSON
errors are recognized, sanitized and bounded.

## Download and upload ports

Download uses `iperf3 -R`; upload uses the standard direction. The phases run sequentially. After a
successful download the same server and preferred port are used for upload. If that port is busy
before upload traffic starts, another permitted port on the **same server** is tried. A completed
download is preserved when upload fails. Download and upload ports are stored separately, and a
normal result is never assembled from two different servers.

## Resource limits

Before starting, the UI shows estimated payload including both directions and warm-up, based on the
lower of advertised capacity, interface speed and configured bitrate. At 40 Gbps, 10 s per direction
is roughly 100 GB before overhead; warm-up and retries can add more. Tests above the configured
high-bandwidth threshold require explicit confirmation. Estimated traffic must fit the maximum
per-test budget and the optional daily budget. Global concurrency and per-machine cooldown limits
are enforced too.

The Go agent receives the estimated cap and kills iperf3 if the cap is exceeded. No recurring
high-bandwidth schedule is created automatically, and public infrastructure is never load-tested in
a loop.

## Per-machine defaults

Machine-specific overrides are optional and inherit every untouched field from the global settings:
provider, transport, server selection/preferred server, interface, IP version, streams, durations,
warm-up, maximum bitrate and maximum traffic. For example, a low-bandwidth VPS can use 2 streams and
5 s while a high-speed host uses 16 streams and a preferred 100 Gbps server. Interface capacity is
used only for server preference and traffic estimation; it is **not** treated as measured internet
bandwidth.

## Persistence and snapshots

Each test stores an effective configuration snapshot at start: provider, transport, selection
strategy, candidate list, chosen server name/host/priority/capacity, port expression, direction,
durations, warm-up, streams, reporting interval, IP version, interface, connection timeout, retry
policy, selection deadline and limits. Later settings edits never alter it.

The row also records server id/hostname/resolved IP, download/upload port, requested/effective
streams, requested/actual durations, port strategy, connection attempts, server fallbacks, selection
time, bytes transferred, final status and structured error code. Renaming or deleting a registry
entry does not make history unreadable.

## API

- `GET/PATCH /api/v1/settings` / `/api/v1/settings/speedtest` — global configuration (admin to write).
- `GET/POST /api/v1/speedtest/servers` — registry list/create.
- `GET/PATCH/DELETE /api/v1/speedtest/servers/:id` — entry details/update/delete.
- `PATCH /api/v1/speedtest/servers/:id/enabled` — enable/disable.
- `POST /api/v1/speedtest/servers/:id/duplicate` — duplicate.
- `PATCH /api/v1/speedtest/servers/reorder` — priority order.
- `POST /api/v1/speedtest/servers/restore-builtins` — explicit restore.
- `POST /api/v1/speedtest/servers/reset` with `{"confirm":"RESET"}` — factory reset.
- `POST /api/v1/speedtest/servers/:id/probe` — TCP connectivity probe from an agent.
- `GET /api/v1/speedtest/servers/:id/probes` / `/results` — recent probes/results.
- `GET/PATCH /api/v1/machines/:id/speedtest-defaults` — per-machine overrides.
- `POST /api/v1/machines/:id/speedtests/preview` — effective settings, candidates and estimate.
- `GET/POST /api/v1/machines/:id/speedtests` — history/start.
- `POST /api/v1/machines/:id/speedtests/:testId/cancel` — cancellation.

Start body accepts legacy `provider`/`port`/`durationSeconds` values as well as the new
`serverSelection`, `preferredServerId`, `portExpression`, `transport`, `direction`,
`downloadDurationSeconds`, `uploadDurationSeconds`, `warmupSeconds`, `streams`,
`reportingIntervalMs`, `ipVersion`, `interfaceName`, `connectionTimeoutMs` and
`confirmHighBandwidth`.

## Agent compatibility and upgrade

The Go agent is the only runtime for new work. A Go agent that advertises
`speedtest-fallback` (source version **0.6.0**) receives the candidate/retry payload and performs
local port and server fallback. Older agents, including `0.5.0` builds, receive the legacy
single-target payload and still run a test; they just cannot retry another port or server. No
redeploy is required for settings changes, but the 0.6.0 agent build is required to gain automatic
fallback.

The agent needs the `iperf3` binary in `PATH`. Missing binaries produce `IPERF3_NOT_INSTALLED` with
an installation hint.

## Security

- Hostnames are validated; values reach `exec` as separate arguments, never through a shell.
- Frontends cannot supply arbitrary iperf3 flags; streams, durations, transport, bitrate and IP
  version are bounded.
- Loopback, private, link-local, CGNAT, multicast and cloud metadata ranges are blocked for custom
  and registry targets unless the admin enables trusted private targets. Trusted private CIDRs can
  further restrict the range.
- Metadata hostnames (for example `metadata.google.internal`) are always rejected.
- The backend resolves custom targets before starting, and the agent resolves again at execution
  time, then connects to the verified address. This defeats DNS rebinding.
- Cancellation kills the iperf3 process group and interrupts retry delays.
- Admin actions are audited; no credentials or raw traffic are sent to the backend.

## Storage and migration

Migration `0009` adds `speedtest_servers`, `speedtest_machine_defaults` and the extended
`speed_tests` columns. Migration `0008` (already deployed) added provider, host, port, duration and
mode. Existing rows remain readable; missing snapshots are shown as legacy results.
