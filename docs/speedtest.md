# Speedtests

## What it measures

A speedtest is started from a machine's **Speedtest** tab by an administrator. The selected **source
machine's Go agent** runs an external [iperf3](https://iperf.fr/) test, not the browser. The dashboard
receives latency, interval throughput and the final result over the existing authenticated dashboard
WebSocket.

The default target is **Scaleway – Vitry**, `ping.online.net` on TCP port **5200**. It is an iperf3
server, not an HTTP endpoint.

| Provider | Location      | Advertised capacity | Hostname                             | Ports     | Default |
| -------- | ------------- | ------------------- | ------------------------------------ | --------- | ------- |
| Scaleway | Vitry         | 100 Gbps            | `ping.online.net`                    | 5200–5209 | 5200    |
| Moji     | Île-de-France | 100 Gbps            | `iperf3.moji.fr`                     | 5200–5240 | 5200    |
| MilkyWan | Croissy       | 40 Gbps             | `speedtest.milkywan.fr`              | 9200–9240 | 9200    |
| Bouygues | Paris         | 10 Gbps             | `paris.bbr.iperf.bytel.fr`           | 9200–9240 | 9200    |
| OVHcloud | Roubaix       | Unspecified         | `lil1-rbx.speedtest.network.ovh.net` | 5201      | 5201    |

The advertised capacity is what the provider publishes. It is not a measurement, a reservation or a
guarantee. A custom `host:port` target is also accepted.

### Agent requirement

The source machine must have the `iperf3` binary installed and executable by the agent service
account. The agent resolves it from `PATH`; for example:

```bash
apt install iperf3
```

When it is missing, the test fails with a clear error such as:

```text
iperf3 is not installed on this machine (not found in PATH); install iperf3 ...
```

The dashboard repeats the installation hint next to the error.

## Phases

1. **Latency** — `6` TCP connection-establishment probes to the iperf3 control port (3–10 allowed).
   The average is shown as latency and the mean absolute difference as jitter. This is a TCP
   handshake time, not ICMP RTT; it includes DNS resolution when the hostname is not cached.
2. **Download** — `iperf3 -c HOST -p PORT -t SECONDS -i 1 --forceflush -R`. Reverse mode makes the
   public server send to the agent.
3. **Upload** — the same command without `-R`.

Each phase emits progress events at roughly one per second, derived from iperf3's interval lines.
The server appends chart points and relays `speedtest.updated` to dashboards, so the gauge and graph
refresh while the test runs. The final sender/receiver summary line supplies the persisted Mbps and
byte count.

### Timeouts and cancellation

- The server computes a total timeout from the requested duration: two directions plus the latency
  phase, bounded to 180 seconds.
- The agent gives iperf3 a context deadline and also enforces the server command deadline.
- On cancellation the agent kills the **process group** (`SIGKILL`), then returns
  `cancelled` (administrator cancel) or `timed_out` (deadline). A 5-second server watchdog finalizes
  rows whose agent never reports back.
- Target errors (DNS failure, refused TCP port, iperf3 protocol errors) are reported as `failed`
  with the iperf3 stderr detail.
- Old iperf3 builds without `--forceflush` are retried once without it.

## Starting a test

The **Run speedtest** button opens a confirmation dialog. It shows the selected source and target,
and validates everything before enabling **Start speedtest**:

- the source machine must be online/degraded, not disabled, and must advertise the `speedtest`
  capability;
- another source machine can be selected from the added machines list; offline machines and agents
  without the capability are greyed out and disabled;
- the target port must be within the provider's published range;
- a custom target must be a valid `host:port`;
- the duration must be a whole number between 3 and 30 seconds;
- the selected machine must not already have an active test.

The collapsible **Advanced options** section contains the provider dropdown, custom address or port,
duration and source machine. Selecting another source starts the test on **that machine's agent** and
stores the result for that machine. The dashboard then switches to the source machine's Speedtest tab.
There is no agent-to-agent speedtest.

## Flow

1. `POST /api/v1/machines/:id/speedtests` (admin) validates the source machine and target. The `:id`
   is the source machine.
2. The server inserts a durable `speed_tests` row with the provider, host, port, duration and mode,
   then enqueues an authenticated `speedtest_start` command for that machine's agent.
3. The command payload contains `mode: "iperf3"`, `targetHost`, `targetPort`, `durationSeconds`,
   `latencyProbes`, `totalTimeoutMs` and a display label.
4. The agent runs the three phases and emits `speedtest_progress`.
5. The server validates the agent boot/session identity, stores live chart points in memory and
   broadcasts `speedtest.updated`.
6. The terminal message (`complete`, `failed`, `cancelled`, `timed_out`) persists the final metrics
   and the bounded sample timeline.
7. A command-result listener is the fallback: an agent error or a command deadline finalizes the row
   so the UI never stays in a running state.

## Safety properties

- **One test per machine.** The service checks active rows and the agent refuses a second concurrent
  speedtest.
- **Bounded.** Durations are 3–30 s per direction; total timeout is bounded to 180 s. Latency probes
  are 3–10.
- **Validated targets.** Known providers force the published hostname and port range. Custom targets
  accept only a hostname/IP and a TCP port between 1 and 65535. Hosts are passed to `exec` as
  separate arguments, never through a shell.
- **Process cleanup.** iperf3 runs in its own process group; cancellation and timeout kill the whole
  group.
- **Does not block telemetry.** Speedtest runs on its own goroutine and context; progress uses the
  existing serialized WebSocket writer.
- **Rate-limited admin action.** Six starts per minute per administrator and three per minute per
  machine (in-process fixed window), returning `429` with `retry-after`.
- **Audited.** `speedtest.start` and `speedtest.cancel` include the machine, test ID and target
  metadata. No credentials are logged.
- **Graceful capability handling.** Older agents without the `speedtest` capability are rejected
  with `422 unsupported_agent`. Offline agents are rejected before a command is queued.

## Storage and API

- `GET /api/v1/machines/:id/speedtests?limit=20` returns history (any authenticated user).
- `POST /api/v1/machines/:id/speedtests` starts a test (admin, rate-limited, audited). Body:

  ```json
  {
    "provider": "scaleway-vitry",
    "port": 5200,
    "durationSeconds": 10,
    "mode": "iperf3"
  }
  ```

  For a custom server, use `"provider": "custom"`, `"host": "speed.example.net"` and `"port": 5200`.
- `POST /api/v1/machines/:id/speedtests/:testId/cancel` cancels an active test (admin, audited).

`speed_tests` now stores `provider`, `target_host`, `target_port`, `duration_seconds` and `mode`
alongside the existing status/result/samples columns. Migration `0008` adds these fields and
backfills historical rows as the legacy HTTP target. Live samples exist only in memory until the
terminal message.

Dashboard message: `{ type: 'speedtest.updated', test: SpeedtestDTO }`. The UI refreshes history
every second while `test.live` is true and every 15 seconds otherwise.

## Configuration

| Variable                         | Default            | Notes                                                       |
| -------------------------------- | ------------------ | ----------------------------------------------------------- |
| `SPEEDTEST_ENABLED`              | `true`             | Set false to disable the action (the API returns 503).      |
| `SPEEDTEST_DURATION_SECONDS`     | `10`               | Default per-direction duration in the dialog, clamped 3–30. |
| `SPEEDTEST_LATENCY_PROBES`       | `6`                | Clamped 3–10.                                               |
| `SPEEDTEST_TIMEOUT_MS`           | `30000`            | Floor for the computed total timeout, clamped 10–60 s.      |
| `SPEEDTEST_RETENTION_DAYS`       | `365`              | Clamped 1–3650; older results are pruned by retention.      |
| `SPEEDTEST_BASE_URL`             | `AGENT_PUBLIC_URL` | Only used by the legacy HTTP mode.                          |
| `SPEEDTEST_DOWNLOAD_DURATION_MS` | `6000`             | Legacy HTTP mode, clamped 2–12 s.                           |
| `SPEEDTEST_UPLOAD_DURATION_MS`   | `5000`             | Legacy HTTP mode, clamped 2–12 s.                           |
| `SPEEDTEST_MAX_DOWNLOAD_BYTES`   | `64 MiB`           | Legacy HTTP mode byte cap.                                  |
| `SPEEDTEST_MAX_UPLOAD_BYTES`     | `8 MiB`            | Legacy HTTP mode byte cap.                                  |

## Legacy self-hosted HTTP mode

The previous ticket-gated HTTP path remains available for compatibility. It is **not** exposed in
the UI; a caller must request it explicitly with `"mode": "http"`:

```text
agent ──HTTPS──► /speedtest/latency   (HTTP time-to-first-byte)
agent ──HTTPS──► /speedtest/download  (bounded stream)
agent ──HTTPS──► /speedtest/upload    (bounded stream)
```

`SPEEDTEST_BASE_URL` must point at the agent ingress listener that routes `/speedtest/*`. The
monitoring server labels that target `Monitoring server (agent ↔ server path)`. It measures the
agent-to-server path and must not be read as the machine's internet bandwidth.

## Caveats

- **Public servers are shared infrastructure.** Repeated runs can be rate-limited or refused by the
  provider. Use short tests and do not hammer them. The in-app rate limits are a second guard.
- **Advertised capacity is not a guarantee.** A 100 Gbps server usually serves many clients; a
  single-stream test may be limited by TCP, the server's scheduling policy, the agent host or the
  path between them.
- **Single TCP stream.** iperf3 runs with its default `-P 1`; it is not a multi-stream saturation
  benchmark.
- **iperf3 must be installed.** The agent does not bundle or download it, and `go install` alone is
  not enough.
- **TCP latency is not ICMP.** It measures handshake time to the iperf3 control port, including DNS
  resolution on the first probe.
- **Agent release identity is capability-gated.** Build and publish a new signed agent release
  before relying on this in production. Older agents do not understand the iperf3 command payload
  and will fail the test; upgrade them first.
