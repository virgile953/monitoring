# Infrastructure Monitoring

Self-hosted infrastructure monitoring and management for a personal fleet of Linux machines.
One Bun process serves the REST API, two WebSocket endpoints and the compiled React frontend;
SQLite is the only datastore. Agents are standalone Go executables that push telemetry outbound
over Tailscale or HTTPS.

**Deployment:** single self-hosted Bun process; dashboard and agent ingress are separate listeners that
can be published under different hostnames. See [`docs/deployment.md`](docs/deployment.md).

## What is implemented

- Machine inventory with stable machine identities, enrollment tokens, approval and recovery.
- Standalone Go x86-64 and ARM64 agents (the supported runtime), systemd lifecycle, local telemetry
  buffering and reconnect. The original TypeScript agent remains in `apps/agent` as legacy history.
- Real CPU, memory, filesystem, disk I/O, network, temperature, hardware, OS update, systemd,
  container (optional) and Tailscale collection.
- Machine process view with CPU, CPU-lazy, resident memory, sorting, filtering and per-process
  CPU/memory history. Commands are executable names only; arguments and environments are never sent.
- Live dashboard over WebSocket, history over REST, time-series rollups and retention.
- First-class network accounting with per-interface counters, quotas, projections and gaps.
- Availability policies, incidents, alert rules, notification destinations (webhook, Discord,
  Telegram, SMTP) and synthetic HTTP/TCP/DNS/TLS monitors.
- Restricted SSH provisioning worker with host-key approval and a separate process.
- Controlled SSH machine actions with exact allowlists and typed confirmation.
- Manual per-machine iperf3 speedtests against external providers (default Scaleway Vitry) with
  live progress, source-machine selection and persisted history; see
  [`docs/speedtest.md`](docs/speedtest.md).
- Signed agent updates, explicit rollback and canary fleet rollouts.
- Distributed agent-to-agent latency matrix with Tailscale defaults.
- Local SQLite verified backups, agent releases, audit log, admin/viewer roles and TOTP 2FA.
- Bun tests, real-agent validation and Playwright browser tests.

The detailed architecture, security boundaries and limitations are in [`docs/`](docs/).

## Repository layout

```text
apps/server        Hono API, WebSocket hub, dashboard/agent listeners, provisioning worker
apps/web           React + Vite + TanStack frontend (shadcn/ui)
apps/agent-go      Go agent: supported/default runtime (`0.6.0`, stable, signed)
apps/agent         Legacy TypeScript agent (frozen, not updated or released by default)
packages/protocol  Shared Zod protocol and DTO contracts
packages/database  Drizzle SQLite schema and migrations
packages/collectors Linux metric collectors
packages/shared    Shared constants, formatting, time, redaction and crypto helpers
deploy             Docker, systemd, Caddy, Traefik, Tailscale and agent scripts
tests              Bun unit/integration tests and Playwright browser tests
docs               Deployment, architecture, security, backup, benchmark and limitation docs
```

## Quick start (development)

Requirements: Bun 1.3+, Linux, and Node only for Playwright tooling.

```bash
bun install
cp .env.example .env
# Set BETTER_AUTH_SECRET, MACHINE_TOKEN_PEPPER, ENCRYPTION_KEY and ADMIN_PASSWORD.
bun run db:migrate
bun run dev
```

Open <http://127.0.0.1:5173>. The API listens on port 3000 and the agent ingress on 3001.
The first administrator is created from `ADMIN_EMAIL` / `ADMIN_PASSWORD` on startup. Public
registration is disabled.

To explore with simulated machines (development only):

```bash
SIMULATOR_ENABLED=true bun run seed:simulator
```

Simulated machines are tagged and flagged in the database; the seeder refuses to run in
production or when `SIMULATOR_ENABLED` is not true.

## Commands

```bash
bun run dev              # API + Vite development servers
bun run build            # production web + server bundles
bun run build:web
bun run build:server
bun run start            # run built server
bun run typecheck        # every workspace
bun run lint
bun run format
bun run test             # Bun unit/integration tests
bun run test:e2e         # Playwright
bun run db:generate      # generate Drizzle migration from schema changes
bun run db:migrate
bun run agent:build      # signed Go agent release for linux amd64 + arm64
bun run agent:build:legacy # legacy TypeScript agent (history only, not the default)
bun run package:deploy   # deploy tarball
bun run benchmark
bun run seed:simulator
```

Agent artifacts and the release manifest are written to `artifacts/agent/`. The Go agent is the
supported release: `bun run agent:build` builds both architectures, marks them `stable`, preserves
historical releases in the manifest and Ed25519-signs it. In production the manifest must be signed;
see [docs/security.md](docs/security.md) and [apps/agent-go/README.md](apps/agent-go/README.md).
The TypeScript agent under `apps/agent` is legacy, frozen at 0.3.0 and not part of the default
release workflow.

## Enroll a machine

1. Sign in as an administrator and open **Agent deployments → Manual**.
2. Create a short-lived, single-use enrollment token (auto-approve or pending approval).
3. Run the generated command as root on the target machine:

   ```bash
   curl -fsSL "https://monitoring.example.com/install.sh?token=enr_..." | sudo bash
   ```

4. The agent starts under systemd as the unprivileged `monitoring-agent` user, enrolls outbound,
   and begins sending heartbeats and telemetry. The token cannot be reused.

SSH-based installation is available through **Agent deployments → SSH provisioning** after an
SSH host key has been explicitly approved.

Uninstall and credential recovery commands are documented in
[docs/deployment.md](docs/deployment.md#agent-operations).

## Production

The supported deployment paths are a dedicated VPS with systemd and Caddy/Traefik, or Docker
Compose/Dokploy. The central application runs as a normal monitored machine with its own agent.
Start with [docs/deployment.md](docs/deployment.md).

## License

Private personal infrastructure project. No license is granted for redistribution.

## Documentation

- [Implementation report](docs/report.md)
- [Operations runbook](docs/operations.md)
- [Deployment](docs/deployment.md)
- [Architecture](docs/architecture.md)
- [Security](docs/security.md)
- [Backups and recovery](docs/backups.md)
- [Benchmarks](docs/benchmarks.md)
- [Limitations](docs/limitations.md)
