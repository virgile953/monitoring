# Resource limits and bounded workloads

Defaults are sized for a small self-hosted installation (a handful of hosts on
one SQLite database). Limits reject or bound pathological input; they are not
capacity targets. Invalid configuration stops startup with an actionable
message.

## HTTP and WebSocket ingress

| Limit                       | Default                                                  | Notes                                                                                           |
| --------------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Dashboard/API request body  | 4 MiB                                                    | `Bun.serve` `maxRequestBodySize`; oversized requests fail at the listener.                      |
| Agent ingress upload body   | `max(64 KiB, SPEEDTEST_MAX_UPLOAD_BYTES + 1 MiB)`        | Allows speedtest transfer plus framing; defaults to 9 MiB.                                      |
| Agent WebSocket frame       | 512 KiB                                                  | `AGENT_MESSAGE_MAX_BYTES`; larger frames are rejected.                                          |
| Agent listener payload cap  | 1 MiB                                                    | WebSocket `maxPayloadLength`; idle timeout 120 s.                                               |
| Dashboard WebSocket message | 64 KiB                                                   | `DASHBOARD_MESSAGE_MAX_BYTES`; dashboard messages are small control frames.                     |
| Per-socket sends            | 10 s window                                              | Agent permits 400 messages and dashboard 100 messages per window; excess messages are rejected. |
| Server send queue           | 1.5 MB per socket                                        | Slow clients exceeding the buffered byte budget are disconnected.                               |
| HTTP rate limits            | 120 req/min per IP; auth sign-in/TOTP/backup-code 10/min | Better Auth rate limiting; enrollment 10/hour/IP.                                               |

## Telemetry and history

| Limit                     | Default                                     | Notes                                                                                                 |
| ------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Telemetry batch items     | Protocol-bounded (`MaxTelemetryBatchItems`) | Agent batches stay below the 512 KiB frame limit; server acknowledges only after persistence.         |
| Agent telemetry queue     | 720 samples (`bufferLimit`)                 | Configurable 30–20,000; oldest samples drop and dropped count is logged if the server is unreachable. |
| Raw telemetry retention   | 24 h (`RAW_RETENTION_HOURS`)                | Rollups: 1 m kept 30 d, 15 m kept 90 d, 1 h kept 365 d.                                               |
| Availability retention    | 365 d                                       | `AVAILABILITY_RETENTION_DAYS`.                                                                        |
| Synthetic monitor checks  | 90 d                                        | `MONITOR_CHECK_RETENTION_DAYS`.                                                                       |
| Latency raw / rollups     | 24 h / 30 d / 90 d / 365 d                  | `LATENCY_*` variables.                                                                                |
| Latency interval          | 60 s, clamped 30–3600 s                     | `LATENCY_INTERVAL_SECONDS`.                                                                           |
| Speedtest history         | 365 d, clamp 1–3650 d                       | `SPEEDTEST_RETENTION_DAYS`.                                                                           |
| Speedtest points/attempts | 600 points, 100 attempts, 50 fallbacks      | Protocol/service caps per test.                                                                       |

Queries accept bounded ranges from the dashboard API; retention workers delete
in batches so long-running cleanup does not hold the database indefinitely.

## Speedtest transfer bounds

| Setting                        | Default | Accepted range / clamp |
| ------------------------------ | ------- | ---------------------- |
| `SPEEDTEST_MAX_DOWNLOAD_BYTES` | 64 MiB  | 1–256 MiB              |
| `SPEEDTEST_MAX_UPLOAD_BYTES`   | 8 MiB   | 1–64 MiB               |
| Download duration              | 6 s     | 2–12 s                 |
| Upload duration                | 5 s     | 2–12 s                 |
| Default duration               | 10 s    | 3–30 s                 |
| Latency probes                 | 6       | 3–10                   |
| Test timeout                   | 30 s    | 10–60 s                |
| iperf3 command timeout         | 420 s   | Internal upper bound.  |

Speedtests are always explicitly initiated by an administrator with a fresh
session. Provider entries in the registry are reference data; they do not
trigger background traffic.

## Background jobs and operations

- Provisioning jobs are leased one at a time by the single worker, bounded by
  per-step timeouts/durations and cancellable. Jobs are persisted in SQLite so
  interrupted work can be marked interrupted at startup.
- Agent commands expire after 45 seconds and are scoped to one machine and an
  allowlisted action.
- Notification delivery retries at most 5 attempts with backoff; retention and
  cleanup workers run on intervals and operate in bounded batches.
- Backup verification runs in a separate child process with a 30-minute cap.

## Configuration errors

`createConfig` / `validateConfig` reject invalid ports, URL origins, missing
secrets in production, conflicting operating modes, unwritable data paths and
invalid retention values at startup. Numeric speedtest/latency bounds are
clamped into their accepted range. Local agent configuration validation reports the
offending field (for example `bufferLimit must be between 30 and 20000`). Centralized
monitoring configuration values are validated against collector bounds and rejected
with typed issues rather than silently clamped; local agent restrictions may apply a
reported `limited` result.
