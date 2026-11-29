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

The 5-second collectors and 10-second heartbeat were active. The agent binary is a self-contained
Bun executable, so its resident memory is higher than a small Go/Rust agent; it remains small enough
for a 1 GB VPS. Production figures should be re-measured with your retention and collector set.

## Frontend

- Production build: ~796 KB JavaScript (243 KB gzip), ~47 KB CSS (8.8 KB gzip). Vite warns about the
  chunk size; the bundle is a single-page app and is cached by the browser.
- Live charts keep bounded per-machine windows; they do not refetch full history for each sample.
- WebSocket fan-out sends telemetry only to subscribed dashboard clients and disconnects clients with
  more than 1.5 MB buffered.

## Agent overhead considerations

- Static hardware inventory is sent at startup and daily, not on every snapshot.
- Expensive collectors (filesystem, updates, Docker, systemd, temperatures) have slower intervals.
- No process inventory, command lines, environment variables or application logs are collected.
- Docker and updates are optional and disabled by default in SSH provisioning.

Re-run the benchmark after schema, index or protocol changes. Do not publish new numbers without
recording the host, workload and command used.

## Peak memory during deployment

On the live 1 GiB Oracle host, the server cgroup reported a 315 MiB startup peak and about 90 MiB
steady-state current memory. The agent cgroup reported a 192 MiB peak during startup/collectors and a
54 MiB RSS at steady state. The agent unit therefore uses a 256 MiB cgroup limit rather than a value
close to the startup peak.
