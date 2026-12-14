# Benchmarks and resource use

These are measured engineering observations on one development host, not capacity guarantees.
Workloads and storage devices differ.

## Test environment

- Linux x86-64, 8 logical cores, 31 GiB RAM, local SSD.
- Bun 1.4.5, SQLite 3.54.1, WAL, WAL autocheckpoint 1000 pages.
- Phase 6.5 matrix measured 2026-12-14 against three isolated Git worktrees:
  - `baseline`: the preserved pre-refactoring state, commit `6c6c90c`.
  - `phase6`: the Phase 6 refactored state, commit `ae3cd51`.
  - `current`: Phase 6.5, branch `refactor/opensource-phase-6-5`.

Every run used a fresh temporary SQLite database, the same synthetic snapshot generator, the same
five query iterations and the same host. Accelerated ingestion means calling the production telemetry
service directly; it is not a real-time capacity guarantee.

## Ingestion and queries

Command (replace `bun run benchmark` with `bun run scripts/benchmark-phase65.ts` inside a worktree):

```bash
BENCH_MACHINES=20 BENCH_SAMPLES=500 BENCH_QUERY_ITERATIONS=5 \
  BENCH_LABEL=current-20 bun run benchmark
```

Samples were 500 per machine for 5, 20 and 50 machines, 200 for 100 machines and 100 for 250 machines.
The table shows one run per cell; treat differences under roughly 5% as noise until repeated.

| Tree     | Machines | Snapshots | Snapshots/s | Ingest p50/p95 µs | Overview ms | History 1h ms | History 24h ms | DB+WAL MB | RSS delta MB |
| -------- | -------: | --------: | ----------: | ----------------: | ----------: | ------------: | -------------: | --------: | -----------: |
| baseline |        5 |     2,500 |         923 |     1,026 / 1,281 |        2.20 |          1.91 |           1.90 |      7.04 |           42 |
| phase6   |        5 |     2,500 |         923 |     1,035 / 1,276 |        2.05 |          1.96 |           1.88 |      7.10 |           41 |
| current  |        5 |     2,500 |         941 |     1,000 / 1,289 |        2.19 |          1.94 |           1.97 |      7.05 |           43 |
| baseline |       20 |    10,000 |         929 |     1,065 / 1,156 |        6.35 |          2.24 |           1.89 |     14.06 |           58 |
| phase6   |       20 |    10,000 |         921 |     1,074 / 1,177 |        6.35 |          2.01 |           1.88 |     14.11 |           60 |
| current  |       20 |    10,000 |         940 |     1,055 / 1,129 |        6.67 |          2.23 |           1.96 |     14.11 |           59 |
| baseline |       50 |    25,000 |         901 |     1,102 / 1,169 |       16.26 |          2.04 |           2.01 |     28.23 |           66 |
| phase6   |       50 |    25,000 |         907 |     1,097 / 1,153 |       15.47 |          2.02 |           1.98 |     28.25 |           75 |
| current  |       50 |    25,000 |         936 |     1,064 / 1,128 |       15.53 |          2.39 |           2.05 |     28.27 |           64 |
| baseline |      100 |    20,000 |         921 |     1,083 / 1,121 |       29.94 |          0.94 |           0.88 |     23.30 |           61 |
| phase6   |      100 |    20,000 |         890 |     1,123 / 1,167 |       29.64 |          0.94 |           0.87 |     23.27 |           57 |
| current  |      100 |    20,000 |         948 |     1,051 / 1,095 |       29.17 |          0.94 |           0.90 |     23.28 |           52 |
| baseline |      250 |    25,000 |         911 |     1,095 / 1,143 |       72.58 |          0.57 |           0.54 |     28.12 |          154 |
| phase6   |      250 |    25,000 |         910 |     1,094 / 1,139 |       73.19 |          0.57 |           0.53 |     28.10 |          136 |
| current  |      250 |    25,000 |         937 |     1,065 / 1,105 |       73.02 |          0.54 |           0.56 |     28.18 |          118 |

Phase 6.5 is within noise of Phase 6 at 5–50 machines and 2–5% faster in accelerated ingestion at 100
and 250 machines. Query latency, database growth and RSS are effectively unchanged. The largest
observable cost is the overview query, which scales at roughly 0.29 ms per machine (about 73 ms at 250
machines). History stays around 2 ms for 50 machines because automatic resolution downsamples longer
windows; the 24-hour query returns fewer points than the one-hour query at 100–250 machines.

Rollups processed 36–348 ms and retention 1.6–7.5 ms per run. Raw storage is roughly 1.2–1.5 KB per
wide snapshot including the WAL; the 4 MB WAL is a steady floor, not proportional to these run sizes.

## Bounded reliability simulation

Command:

```bash
bun run benchmark:soak --machines 20 --seconds 30 --dashboards 2 --reconnect 5
# Equivalent environment variables remain supported:
# SOAK_MACHINES=20 SOAK_SECONDS=30 SOAK_DASHBOARD_CLIENTS=2 SOAK_RECONNECT_INTERVAL=5 \
#   bun run benchmark:soak
```

The soak test starts a real server on loopback with a temporary database, enrolls ten synthetic agents
through the public API and inserts additional machines directly to avoid the ten-per-hour enrollment
rate limit. Every agent opens a real WebSocket, announces, and sends one telemetry batch per second.
Dashboard clients subscribe and reconnect. The loop issues overview, machine list, network and
per-machine history/latest requests every second, samples child RSS and database/WAL size, and
reconnects an agent every five seconds.

Before the measured workload starts, the harness verifies that every synthetic machine has both
acknowledged and persisted at least one sample. After the workload it stops generating samples and
waits up to a bounded drain limit (`--drain-ms` or `SOAK_DRAIN_MS`, default 10 seconds) for pending
acknowledgements. Reconnects wait briefly for in-flight acknowledgements; any in-flight sample dropped
by an intentional reconnect is recorded explicitly as an expected omission. The final report
distinguishes generated, transmitted, acknowledged, persisted, duplicate, expected-omission and
unexplained-missing samples, with per-machine discrepancies. For this controlled lossless local
test the harness requires exact persistence accounting, zero unexplained missing samples, zero
duplicates, an empty drain and at least one generated and persisted sample; a zero-sample run cannot
report success.

| Metric (20 machines, 30 s)      |                 Result |
| ------------------------------- | ---------------------: |
| HTTP requests / errors          |                161 / 0 |
| HTTP p50 / p95 / p99            | 1.34 / 8.74 / 15.51 ms |
| Telemetry sent / persisted rows |              600 / 600 |
| Persisted machines              |                     20 |
| WebSocket messages / errors     |              1,789 / 0 |
| Agent / dashboard reconnects    |                  5 / 3 |
| Peak / final server RSS         |           151 / 123 MB |
| Peak database / WAL             |         1.16 / 4.01 MB |
| Server exit                     |              clean (0) |

This is a short smoke test, not evidence of multi-day reliability. It does not exercise live
configuration updates because the current server has no settings publisher, and it does not run
external speedtests, SSH provisioning or synthetic monitors. Run it with a longer `SOAK_SECONDS` on
the target host before relying on memory or connection bounds; `SOAK_SECONDS` accepts up to 86400 and
`SOAK_MACHINES` up to 500. An optional overnight workload uses the same isolated harness, for example
`bun run benchmark:soak --machines 20 --seconds 28800 --dashboards 2 --reconnect 60 --drain-ms 15000`.

## Live real-agent run

A compiled agent monitored the development machine against a real server and SQLite database for
22+ minutes. These historical figures were measured with the removed legacy Bun agent, which had
higher resident memory than the current static Go agent, and are retained as a conservative upper
bound for a 1 GiB VPS:

| Component                    |        Observed |
| ---------------------------- | --------------: |
| Central server RSS           |          ~99 MB |
| Central server CPU           |           ~0.3% |
| Agent RSS                    |          ~73 MB |
| Agent CPU                    |           ~0.1% |
| SQLite DB + WAL after 22 min | 1.7 MB + 4.1 MB |

## Frontend

- Current production build: 1,071 KB JavaScript (313.9 KB gzip). Vite warns about the chunk size;
  the bundle is a single-page app and is cached by the browser.
- Live charts keep bounded per-machine windows; they do not refetch full history for each sample.
- WebSocket fan-out sends telemetry only to subscribed dashboard clients and disconnects clients with
  more than 1.5 MB buffered.

## Agent overhead considerations

- Static hardware inventory is sent at startup and daily, not on every snapshot.
- Expensive collectors (filesystem, updates, Docker, systemd, temperatures) have slower intervals.
- The process collector reads `/proc/<pid>/stat` and an executable basename only. Command-line
  arguments, environment variables and application logs are never collected. Live output is capped
  at 160 processes, durable history at 48 processes per minute.
- On a 445-process development host, 30 collections over 2.5 minutes used ~409 ms of CPU time total
  (0.27% of one core) and returned about 90 rows per sample. The measuring process's RSS rose by
  ~18 MB from its pre-collection baseline; this is a short-run observation, not a memory guarantee.
- Docker and updates are optional and disabled by default in SSH provisioning.

Process history is deliberately bounded: at most 48 rows per machine per minute, or 69,120 rows per
machine per day, and it follows the 24-hour raw retention window. The durable live JSON snapshot is
written at most every 15 seconds while an in-memory copy serves the five-second table refresh. Six
machines therefore cap process history at roughly 415,000 rows/day before retention, rather than one
row per process per five-second sample.

Re-run the benchmark after schema, index or protocol changes. Do not publish new numbers without
recording the host, workload and command used.

## Peak memory during deployment

On the live 1 GiB Oracle host, the server cgroup reported a 315 MiB startup peak and about 90 MiB
steady-state current memory. The agent cgroup reported a 192 MiB peak during startup/collectors and a
54 MiB RSS at steady state. The agent unit therefore uses a 256 MiB cgroup limit rather than a value
close to the startup peak.

## Production regression and fixes (2026-12-01)

The 1 GiB Oracle host exposed a different bottleneck from the synthetic benchmark: a synchronous
`VACUUM INTO` plus `PRAGMA integrity_check` plus a whole-file SHA-256 blocked the Bun event loop while
copying a 552 MB database. HTTP requests took hundreds of seconds (one `/latest` request took 427 s),
and agents timed out on telemetry acknowledgements.

Changes made and verified on the production host:

| Change                                                                         | Result                                                            |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| Backup moved to a separate Bun child process; streamed SHA-256                 | 489 MB backup completed in 849 s with the API responsive          |
| Composite `(machine_id, snapshot_sequence)` indexes on sample tables           | `EXPLAIN QUERY PLAN` uses the new index for latest-sample lookups |
| Raw network samples only for accounting/ethernet/wireless/Tailscale interfaces | One Docker host dropped from ~33 interface rows per snapshot to 2 |
| Batch ingestion in one SQLite transaction                                      | Agent acknowledgement timeouts and reconnect loops stopped        |
| Retention deletes scoped per machine and in 5,000-row batches                  | 13,828 old raw rows removed in under a second on the next run     |

Observed after deployment (six monitored machines): no agent reconnect or acknowledgement-timeout
events for over three minutes, readiness latency 1.6 ms, server current memory ~108 MB, server CPU
~5% of one core averaged over the observation window, WAL ~4.3 MB. The machine list loaded in 763 ms
from the public HTTPS endpoint and a machine detail page made two history requests instead of a
request storm.

Redis was deliberately not added. The application is a single Bun process with one SQLite writer;
adding Redis would duplicate state, introduce cache invalidation between SQLite and Redis, and cost
another 50-100 MB on a 1 GiB host without addressing the blocking backup or write amplification.
