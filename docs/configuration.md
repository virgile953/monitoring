# Configuration reference

The server reads configuration from environment variables at startup. `createConfig` in
`apps/server/src/config.ts` is the single construction path; invalid values stop startup with an
actionable message instead of falling back silently.

Environment variables are resolved in this order:

1. `bun run setup` and `bun run demo` write a local env file (`.env` and `.demo/demo.env`).
2. The process environment, including variables loaded by Bun from the nearest `.env` file.
3. Built-in defaults for optional settings.

Persisted user preferences (dashboard settings, alert rules, speedtest registry) live in SQLite and
take precedence over installation defaults. Changing a default here never overwrites a value an
administrator already saved. A fresh database is seeded from the installation configuration; an
existing database keeps its stored values.

Values marked **sensitive** must never be committed, logged or copied into an image layer.

## Core application

| Variable               | Type   | Default                 | Notes                                                                  |
| ---------------------- | ------ | ----------------------- | ---------------------------------------------------------------------- |
| `NODE_ENV`             | enum   | `development`           | `development`, `test` or `production`.                                 |
| `APP_URL`              | URL    | `http://localhost:3000` | Public dashboard origin used by Better Auth and trusted origins.       |
| `ALLOW_INSECURE_HTTP`  | bool   | `false`                 | Allows an `http://` `APP_URL` in production. Evaluation installs only. |
| `LOG_LEVEL`            | enum   | `info`                  | `debug`, `info`, `warn` or `error`.                                    |
| `METRICS_ENABLED`      | bool   | `false`                 | Reserved; no metrics endpoint is exposed by the current server.        |
| `AGENT_LATEST_VERSION` | string | `0.6.0`                 | Version label used when a machine does not report one.                 |

## HTTP listeners

The dashboard/API listener and the agent ingress are separate sockets. Bind addresses are internal;
the public origins are advertised to browsers and agents.

| Variable           | Type   | Default                | Notes                                                    |
| ------------------ | ------ | ---------------------- | -------------------------------------------------------- |
| `APP_BIND_HOST`    | string | `127.0.0.1`            | Dashboard/API bind address. Use `0.0.0.0` in containers. |
| `APP_PORT`         | int    | `3000`                 | Must differ from `AGENT_PORT`.                           |
| `AGENT_BIND_HOST`  | string | `127.0.0.1`            | Agent ingress bind address.                              |
| `AGENT_PORT`       | int    | `3001`                 | Must differ from `APP_PORT`.                             |
| `AGENT_PUBLIC_URL` | URL    | derived from `APP_URL` | Origin agents use for enrollment and WebSocket upgrades. |

## Storage

All paths must be writable by the application user. Existing paths are checked for the expected
file/directory type at startup.

| Variable              | Type | Default                    | Notes                                                  |
| --------------------- | ---- | -------------------------- | ------------------------------------------------------ |
| `DATA_DIR`            | path | `<repo>/data`              | State root; contains the database and known hosts.     |
| `DATABASE_PATH`       | path | `<data>/monitoring.sqlite` | SQLite file. Create it with migrations, never by hand. |
| `BACKUP_DIR`          | path | `<data>/backups`           | Verified local SQLite backups.                         |
| `STATIC_DIR`          | path | `<repo>/apps/web/dist`     | Compiled dashboard. Missing build returns 503.         |
| `AGENT_ARTIFACTS_DIR` | path | `<repo>/artifacts/agent`   | Agent binaries and `manifest.json`.                    |

## Authentication and first administrator

| Variable               | Type   | Required           | Notes                                                                                         |
| ---------------------- | ------ | ------------------ | --------------------------------------------------------------------------------------------- |
| `BETTER_AUTH_SECRET`   | secret | production         | At least 32 characters. Signs dashboard sessions. Never reuse another secret.                 |
| `MACHINE_TOKEN_PEPPER` | secret | recommended        | Peppers hashed agent credentials. Defaults to the auth secret for development only.           |
| `ENCRYPTION_KEY`       | secret | recommended        | Encrypts stored integration secrets. Defaults to the auth secret for development only.        |
| `ADMIN_EMAIL`          | email  | first start        | Used only while the user table is empty.                                                      |
| `ADMIN_PASSWORD`       | secret | first start        | Minimum 12 characters. Remove after the first administrator exists if you prefer.             |
| `DASHBOARD_PUBLIC`     | bool   | no (default false) | Allow non-private dashboard clients. Enable only behind a trusted TLS proxy.                  |
| `TRUSTED_ORIGINS`      | list   | no                 | Extra CSRF/auth origins, comma-separated. `APP_URL` and the Vite origins are always accepted. |
| `TRUSTED_PROXIES`      | list   | `127.0.0.1,::1`    | Proxies whose forwarding headers are trusted.                                                 |

## Backups and retention

| Variable                       | Type | Default | Notes                                        |
| ------------------------------ | ---- | ------- | -------------------------------------------- |
| `BACKUP_SCHEDULE_HOURS`        | int  | `24`    | Interval between automatic verified backups. |
| `BACKUP_RETENTION_DAYS`        | int  | `14`    | Backups older than this are pruned.          |
| `RAW_RETENTION_HOURS`          | int  | `24`    | Raw telemetry retention.                     |
| `ROLLUP_1M_RETENTION_DAYS`     | int  | `30`    | One-minute rollups.                          |
| `ROLLUP_15M_RETENTION_DAYS`    | int  | `90`    | Fifteen-minute rollups.                      |
| `ROLLUP_1H_RETENTION_DAYS`     | int  | `365`   | Hourly rollups.                              |
| `AVAILABILITY_RETENTION_DAYS`  | int  | `365`   | Availability events.                         |
| `MONITOR_CHECK_RETENTION_DAYS` | int  | `90`    | Synthetic monitor checks.                    |
| `SPEEDTEST_RETENTION_DAYS`     | int  | `365`   | Speedtest history.                           |

## Latency measurements

| Variable                        | Type | Default | Notes                                |
| ------------------------------- | ---- | ------- | ------------------------------------ |
| `LATENCY_ENABLED`               | bool | `true`  | Schedules distributed latency plans. |
| `LATENCY_INTERVAL_SECONDS`      | int  | `60`    | Clamped to 30–3600.                  |
| `LATENCY_RAW_RETENTION_HOURS`   | int  | `24`    | Raw measurements.                    |
| `LATENCY_5M_RETENTION_DAYS`     | int  | `30`    | Five-minute rollups.                 |
| `LATENCY_HOURLY_RETENTION_DAYS` | int  | `90`    | Hourly rollups.                      |
| `LATENCY_DAILY_RETENTION_DAYS`  | int  | `365`   | Daily rollups.                       |

Tailscale is optional. When it is not installed, machines simply report no Tailscale metadata and
latency targets must use explicit addresses.

## Speedtests

Speedtests execute `iperf3` on the monitored machine. The server only selects a target and validates
the request; disabling this feature does not affect telemetry.

| Variable                         | Type | Default    | Notes                                          |
| -------------------------------- | ---- | ---------- | ---------------------------------------------- |
| `SPEEDTEST_ENABLED`              | bool | `true`     | Expose the speedtest API and UI.               |
| `SPEEDTEST_BASE_URL`             | URL  | derived    | Origin used for the legacy HTTP transfer mode. |
| `SPEEDTEST_DURATION_SECONDS`     | int  | `10`       | Clamped to 3–30.                               |
| `SPEEDTEST_DOWNLOAD_DURATION_MS` | int  | `6000`     | Clamped to 2000–12000.                         |
| `SPEEDTEST_UPLOAD_DURATION_MS`   | int  | `5000`     | Clamped to 2000–12000.                         |
| `SPEEDTEST_MAX_DOWNLOAD_BYTES`   | int  | `67108864` | Clamped to 1 MiB–256 MiB.                      |
| `SPEEDTEST_MAX_UPLOAD_BYTES`     | int  | `8388608`  | Clamped to 1 MiB–64 MiB.                       |
| `SPEEDTEST_LATENCY_PROBES`       | int  | `6`        | Clamped to 3–10.                               |
| `SPEEDTEST_TIMEOUT_MS`           | int  | `30000`    | Clamped to 10000–60000.                        |

Server registries, ports and per-machine defaults are managed in **Settings → Speedtests** and are
stored in SQLite.

## SSH provisioning (optional)

Provisioning is disabled by default. It runs in a separate worker with no HTTP listener; the
dashboard server never opens SSH connections.

| Variable                       | Type | Default                    | Notes                                        |
| ------------------------------ | ---- | -------------------------- | -------------------------------------------- |
| `PROVISIONING_ENABLED`         | bool | `false`                    | Enables the worker and the provisioning API. |
| `PROVISIONING_ALLOWED_HOSTS`   | list | empty (deny all)           | Exact hosts or `*.suffix` wildcards.         |
| `PROVISIONING_KEY_DIR`         | path | `/etc/monitoring/ssh-keys` | Read-only SSH key directory for the worker.  |
| `PROVISIONING_KNOWN_HOSTS_DIR` | path | `<data>/known-hosts`       | Approved host keys.                          |
| `PROVISIONING_ARTIFACTS_DIR`   | path | `<repo>/artifacts/agent`   | Signed agent artifacts to install.           |

Host keys must be approved explicitly before a job can run. Keep the key directory readable only by
the worker account.

## Agent release signing

| Variable                   | Type | Default | Notes                                                |
| -------------------------- | ---- | ------- | ---------------------------------------------------- |
| `AGENT_SIGNING_PUBLIC_KEY` | PEM  | empty   | Ed25519 public key used to verify release manifests. |

Production installs should require signed manifests. The corresponding private key belongs only to
the release builder and must never be stored in the repository or image.

## Development, testing and demonstration

| Variable            | Type | Default | Notes                                                            |
| ------------------- | ---- | ------- | ---------------------------------------------------------------- |
| `SIMULATOR_ENABLED` | bool | `false` | Allows the simulator seeder and synthetic machines.              |
| `DEMO_MODE`         | bool | `false` | Disables remote operations in the API and shows the demo banner. |

`bun run demo` manages these values in `.demo/demo.env`; do not set them in a normal installation.
`SIMULATOR_LOOP` is read only by `scripts/seed-simulator.ts` when it is invoked directly.

## Configuration mistakes

Startup fails with a `ConfigError` naming the variable when a URL, port, directory, log level or
password is invalid. `bun run setup` checks the same rules before creating a local installation.
