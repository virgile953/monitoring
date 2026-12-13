# Benchmarks and resource use

These are measured engineering observations on one development host, not capacity guarantees.
Workloads and storage devices differ.

## Test environment

- Linux x86-64, 8 logical cores, 31 GiB RAM, local SSD.
- Bun 1.4.5, SQLite WAL, WAL autocheckpoint 1000 pages.
- Benchmark date: 2026-11-29/30.

## Ingestion and queries

Command:

```bash
BENCH_MACHINES=10 BENCH_SAMPLES=500 LOG_LEVEL=error bun run benchmark
```

| Metric                     |                 Result |
| -------------------------- | ---------------------: |
| Machines / snapshots       |             10 / 5,000 |
| Ingestion wall time        |               5,195 ms |
| Ingestion rate             |        962 snapshots/s |
| Per snapshot               |               1,039 µs |
| Database size after ingest |                4.91 MB |
| Bytes per snapshot         |                 ~981 B |
| History 1 hour             |    2.92 ms, 500 points |
| History 24 hours           |    2.02 ms, 500 points |
| Overview query             |                3.58 ms |
| Process RSS before → after | 67 MB → 99 MB (+32 MB) |

At a 5-second interval, ten machines produce 172,800 snapshots/day. At ~1 KB per wide snapshot this
is roughly 170 MB/day of raw data before rollups, bounded by raw retention. Twenty machines at the
same cadence would be roughly 340 MB/day. These figures exclude WAL, filesystem and disk samples,
rollups and backups. Set retention and disk alerts accordingly. The benchmark's
`projected20Machines365Days` field is intentionally not asserted.

## Live real-agent run

A compiled agent monitored the development machine against a real server and SQLite database for
22+ minutes:

| Component                    |        Observed |
| ---------------------------- | --------------: |
| Central server RSS           |          ~99 MB |
| Central server CPU           |           ~0.3% |
| Agent RSS                    |          ~73 MB |
| Agent CPU                    |           ~0.1% |
| SQLite DB + WAL after 22 min | 1.7 MB + 4.1 MB |

The 5-second collectors and 10-second heartbeat were active. These figures were measured with the
legacy Bun 0.3.0 agent, which is a self-contained Bun executable and therefore has higher resident
memory than the current static Go agent; they remain useful as a conservative upper bound for the
1 GB VPS. Production figures should be re-measured with your retention and collector set.

## Frontend

- Production build with the process view: ~854 KB JavaScript (257 KB gzip), ~51 KB CSS (9.3 KB
  gzip). Vite warns about the chunk size; the bundle is a single-page app and is cached by the browser.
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
