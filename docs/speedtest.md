# Self-hosted speedtests

## What it measures

A speedtest is started from a machine's **Speedtest** tab by an administrator. The Go agent runs the
test, not the browser. The dashboard receives live progress over the existing authenticated dashboard
WebSocket.

The default target is the monitoring server itself, on the agent ingress listener:

```text
agent ──HTTPS──► /speedtest/latency   (HTTP time-to-first-byte)
agent ──HTTPS──► /speedtest/download  (bounded stream)
agent ──HTTPS──► /speedtest/upload    (bounded stream)
```

This is deliberately **not** a fast.com/speedtest.net internet benchmark. It measures the
agent-to-monitoring-server network path, including Tailscale, the VPS, the reverse proxy and the
server's own uplink. The dashboard labels the target as
`Monitoring server (agent ↔ server path)` and shows the same caveat next to every result. The path can
be a useful signal (it is the path telemetry already uses), but it must not be read as the machine's
internet download/upload speed.

No third-party SaaS or `speedtest-cli` binary is required. `SPEEDTEST_BASE_URL` can point at a
different host that implements the same three endpoints, but the shipped server is the supported
target. When the base does not match the configured dashboard or agent host, results are labeled
`Custom transfer endpoint (host)`. If a public benchmark is ever added, it must remain opt-in and fail
gracefully.

## Flow

1. `POST /api/v1/machines/:id/speedtests` (admin) validates:
   - the agent is online or degraded;
   - the agent advertised the `speedtest` capability in its announcement;
   - no speedtest is active for the machine.
2. The server inserts a durable `speed_tests` row, issues a one-time ticket, and enqueues an
   authenticated `speedtest_start` command through the existing agent command table.
3. The command payload contains the ticket URLs, probe count, per-phase durations, byte caps and a
   total timeout. The agent validates every field before opening a connection.
4. The agent runs latency (HTTP TTFB, 6 probes by default), download, then upload. It emits
   `speedtest_progress` at roughly 5 Hz (200 ms), including instantaneous Mbps, phase, bytes and
   elapsed time.
5. The server validates the agent's boot/session identity, appends chart points in memory, and emits
   `speedtest.updated` to subscribed dashboards.
6. The terminal progress message (`complete`, `failed`, `cancelled`, `timed_out`) persists the final
   latency, jitter, download, upload, byte count and chart samples in SQLite. The ticket is revoked
   immediately.
7. A command-result listener is the fallback: an agent error, a command deadline, or a stale row
   finalizes the test as failed/timed out so the UI never stays in a running state.

## Safety properties

- **One test per machine.** The start path checks active rows before insert, and the agent also
  refuses a second concurrent test.
- **Bounded.** Defaults are 6 s download, 5 s upload, 64 MiB down, 8 MiB up, 6 latency probes and a
  30 s total timeout. The agent clamps to 1–256 MiB, 1–15 s phases and a 5–60 s total. The command
  deadline and the server row deadline are both enforced. A 5 s watchdog closes abandoned rows as
  `timed_out`.
- **Ticket-gated transfers.** `/speedtest/*` is reachable on the agent ingress listener, but every
  request needs a 192-bit random token tied to one test. Tokens expire with the test, are deleted at
  the terminal message, and each endpoint has a small per-test request budget. The endpoints are not
  an open relay.
- **Does not block telemetry.** The command runs on a separate goroutine. Progress is sent through
  the existing serialized WebSocket writer with one message per 200 ms. Heartbeats, collectors and
  other commands keep their own loops.
- **Rate-limited admin action.** Six starts per minute per administrator and three per minute per
  machine (in-process fixed window), returning `429` with `retry-after`.
- **Audited.** `speedtest.start` and `speedtest.cancel` are written to the audit log with machine,
  test ID and target. The token URLs are never logged.
- **Graceful capability handling.** Older agents that do not announce `speedtest` are rejected with
  `422 unsupported_agent` and a readable UI reason. Offline agents are rejected before a command is
  queued.
- **Cancellation.** `POST /api/v1/machines/:id/speedtests/:testId/cancel` marks the row
  `cancel_requested`, enqueues a `speedtest_cancel` command, and the agent cancels the run context
  with `speedtest.ErrCanceled`. The terminal message stores `cancelled`.

## Configuration

| Variable                         | Default             | Notes                                                      |
| -------------------------------- | ------------------- | ---------------------------------------------------------- |
| `SPEEDTEST_ENABLED`              | `true`              | Set false to disable the action (the API returns 503).     |
| `SPEEDTEST_BASE_URL`             | `AGENT_PUBLIC_URL`  | Absolute `http(s)://` base reachable by agents.            |
| `SPEEDTEST_DOWNLOAD_DURATION_MS` | `6000`              | Clamped 2000–12000.                                        |
| `SPEEDTEST_UPLOAD_DURATION_MS`   | `5000`              | Clamped 2000–12000.                                        |
| `SPEEDTEST_MAX_DOWNLOAD_BYTES`   | `67108864` (64 MiB) | Clamped 1–256 MiB.                                         |
| `SPEEDTEST_MAX_UPLOAD_BYTES`     | `8388608` (8 MiB)   | Clamped 1–64 MiB. The agent ingress body limit follows it. |
| `SPEEDTEST_LATENCY_PROBES`       | `6`                 | Clamped 3–10.                                              |
| `SPEEDTEST_TIMEOUT_MS`           | `30000`             | Clamped 10000–60000; drives the command and row deadline.  |
| `SPEEDTEST_RETENTION_DAYS`       | `365`               | Clamped 1–3650; older results are pruned by retention.     |

The reverse proxy in front of the agent ingress must route `/speedtest/*` to the same listener as
`/ws/agent`. If it does not, set `SPEEDTEST_BASE_URL` to a base that does. This repository does not
change production proxy configuration.

## Storage and API

- `GET /api/v1/machines/:id/speedtests?limit=20` returns history (any authenticated user).
- `POST /api/v1/machines/:id/speedtests` starts a test (admin, rate-limited, audited).
- `POST /api/v1/machines/:id/speedtests/:testId/cancel` cancels an active test (admin, audited).
- `speed_tests` stores the terminal result and a bounded sample timeline. Live samples exist only in
  memory until the terminal message.
- Dashboard message: `{ type: 'speedtest.updated', test: SpeedtestDTO }`. The UI updates the gauge and
  graph at roughly 5 Hz while `test.live` is true.

## Caveats

- **Not an internet benchmark.** See above. A test can be fast because both sides are on the same
  Tailscale tailnet or the same host, and slow because the monitoring VPS uplink is slow.
- **Byte caps can under-report fast links.** A 1 Gbps path can move 64 MiB in well under a second, so
  the measured average may be limited by the cap rather than the link. The upload cap is lower
  (8 MiB by default) because the agent ingress request-body limit follows it; raise both deliberately
  if needed. The UI always shows the cap.
- **HTTP TTFB is not ICMP RTT.** Latency includes TCP/TLS setup for the first probe and HTTP
  processing; it is a useful application-level number, not a packet-level RTT.
- **Agent release identity is capability-gated.** The source now announces `speedtest`, but the
  version string was not bumped in this change because release artifacts/signing are deployment
  steps. Build and publish a new signed agent release (and bump the version) before enabling this in
  production. Old binaries are correctly rejected via the capability check.
- **No packet loss, bufferbloat or multi-stream testing.** The transfer is a single HTTP stream per
  phase, intentionally simple and bounded.
