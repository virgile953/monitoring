# Deployment

## 1. Prerequisites

- Ubuntu 24.04 LTS or Debian 12 (x86-64 or ARM64), 1 vCPU / 1 GB RAM minimum.
- Bun 1.3+.
- A domain name, and Caddy or Traefik for HTTPS.
- Tailscale on the monitoring host and on monitored machines (recommended).
- OpenSSH client only on the **provisioning worker**, never exposed to the browser.

The central process needs outbound network access for notifications and monitors, inbound access
on the dashboard and agent ports, and a persistent directory for SQLite, backups and artifacts.
It does not require PostgreSQL, Redis, Kubernetes, Cloudflare or another SaaS.

### Terminology

| Term                     | Meaning                                                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Dashboard URL            | Externally advertised base URL of the web UI (`APP_URL`, also `BETTER_AUTH_URL`).                            |
| Dashboard listener       | Local socket the Bun server binds for the UI and REST API (`APP_BIND_HOST:APP_PORT`).                        |
| Agent public URL         | Externally advertised base URL agents enroll against and connect to (`AGENT_PUBLIC_URL`).                    |
| Agent ingress listener   | Local socket the second Bun server binds for agent enrollment and WebSockets (`AGENT_BIND_HOST:AGENT_PORT`). |
| Data directory           | Writable state root (`DATA_DIR`); contains the SQLite database and known-hosts state.                        |
| Database path            | SQLite file (`DATABASE_PATH`), normally inside the data directory.                                           |
| Backup directory         | Verified SQLite backups (`BACKUP_DIR`).                                                                      |
| Agent artifact directory | Signed agent binaries and `manifest.json` (`AGENT_ARTIFACTS_DIR`).                                           |

`*_BIND_HOST` values are internal addresses. `APP_URL` and `AGENT_PUBLIC_URL` are externally
reachable origins; a reverse proxy terminates TLS and forwards to the bind addresses. Keep the
dashboard and agent ingress on separate hostnames (or ports) so agent traffic can be firewalled
independently.

## 2. Systemd installation (standalone VPS)

Create service accounts and directories:

```bash
sudo useradd --system --home /var/lib/monitoring --shell /usr/sbin/nologin monitoring
sudo useradd --system --user-group --create-home --home /var/lib/monitoring-provisioner \
  --shell /usr/sbin/nologin monitoring-provisioner
sudo install -d -o monitoring -g monitoring -m 2770 /var/lib/monitoring
sudo install -d -o monitoring -g monitoring -m 0700 /var/lib/monitoring/backups
sudo install -d -o root -g monitoring -m 0750 /etc/monitoring
sudo install -d -o root -g monitoring-provisioner -m 0750 /etc/monitoring/ssh-keys
sudo install -d -o monitoring-provisioner -g monitoring-provisioner -m 0700 \
  /var/lib/monitoring-provisioner/known-hosts
```

Install the release under `/opt/monitoring` (tarball from `bun run package:deploy` or a git
checkout), then build it as the deployment user:

```bash
cd /opt/monitoring
bun install --frozen-lockfile
bun run build
```

Create `/etc/monitoring/monitoring.env` from `.env.example`. At minimum:

```dotenv
NODE_ENV=production
APP_URL=https://monitoring.example.com
APP_PORT=3000
APP_BIND_HOST=127.0.0.1
AGENT_PORT=3001
AGENT_BIND_HOST=127.0.0.1
AGENT_PUBLIC_URL=https://agents.example.com
DATA_DIR=/var/lib/monitoring
DATABASE_PATH=/var/lib/monitoring/monitoring.sqlite
BACKUP_DIR=/var/lib/monitoring/backups
AGENT_ARTIFACTS_DIR=/opt/monitoring/artifacts/agent
AGENT_LATEST_VERSION=0.6.0
STATIC_DIR=/opt/monitoring/apps/web/dist
BETTER_AUTH_SECRET=<48+ random chars>
BETTER_AUTH_URL=https://monitoring.example.com
MACHINE_TOKEN_PEPPER=<48+ random chars>
ENCRYPTION_KEY=<48+ random chars>
ADMIN_EMAIL=you@example.com
ADMIN_PASSWORD=<at least 12 characters>
DASHBOARD_PUBLIC=false
TRUSTED_PROXIES=127.0.0.1,::1
LOG_LEVEL=info
```

Generate independent secrets with `openssl rand -base64 48`. Never reuse one value. The server
refuses to start in production without a strong auth secret and an HTTPS `APP_URL`, unless
`ALLOW_INSECURE_HTTP=true` is deliberately set.

Set ownership and install the units:

```bash
sudo chown root:monitoring /etc/monitoring/monitoring.env
sudo chmod 0640 /etc/monitoring/monitoring.env
sudo cp deploy/systemd/monitoring.service /etc/systemd/system/
# Needed only when the provisioner shares the SQLite WAL:
sudo install -d /etc/systemd/system/monitoring.service.d
sudo cp deploy/systemd/monitoring-db-sharing.conf \
  /etc/systemd/system/monitoring.service.d/provisioning-db.conf
sudo systemctl daemon-reload
sudo systemctl enable --now monitoring
curl -fsS http://127.0.0.1:3000/api/v1/ready
```

Migrations run automatically at startup. The first administrator is created from the environment
only when the user table is empty. Remove `ADMIN_PASSWORD` from the environment after bootstrap if
you prefer, but keep the remaining secrets.

### Agent artifacts and signing

The supported agent is the Go implementation in `apps/agent-go`. Build both architectures on a Linux
host with Go 1.23+:

```bash
openssl genpkey -algorithm ed25519 -out /etc/monitoring/agent-signing-private.pem
openssl pkey -in /etc/monitoring/agent-signing-private.pem -pubout -out /etc/monitoring/agent-signing-public.pem
AGENT_SIGNING_PRIVATE_KEY=/etc/monitoring/agent-signing-private.pem bun run agent:build
```

`bun run agent:build` compiles the Go agent for `amd64` and `arm64`, updates
`artifacts/agent/manifest.json` as `stable`, preserves historical releases already in that manifest
(including the Bun `0.1.0`–`0.3.0` history), and signs the manifest. The legacy TypeScript agent is
available only through `bun run agent:build:legacy`; it is frozen at 0.3.0 and is not the release
default.

Copy `artifacts/agent/` to `AGENT_ARTIFACTS_DIR` and set `AGENT_SIGNING_PUBLIC_KEY` to the public
PEM and `AGENT_LATEST_VERSION=0.6.0`. Production release sync rejects unsigned or invalid
manifests. Keep the private key offline; it is only needed when publishing a release.

## 3. Restricted SSH provisioning worker (optional)

Provisioning is deliberately a separate process and service account. If the dashboard reports
**SSH provisioning is disabled on this server**, that is expected until all of the following are true:

1. `PROVISIONING_ENABLED=true` in the central environment.
2. The isolated `monitoring-provisioner` worker is installed, running and using the same database.
3. A dedicated SSH private key exists under `PROVISIONING_KEY_DIR` and its public key is authorized on
   the target for a deployment account with narrowly scoped sudo rights.
4. The target hostname is present in `PROVISIONING_ALLOWED_HOSTS`, and its observed host key has been
   explicitly approved in the UI.

Do not enable provisioning by copying a personal SSH key or by using a password login. Generate a
deployment-only key, authorize it on the target, then enable the worker. Enable it only on hosts that
need automatic installation:

Add the provisioning settings to the **central** `/etc/monitoring/monitoring.env` (both processes
read it). The worker unit also reads `/etc/monitoring/provisioner.env` for values unique to the
worker:

```dotenv
PROVISIONING_ENABLED=true
PROVISIONING_ALLOWED_HOSTS=server1.example.com,*.internal.example.com
PROVISIONING_KEY_DIR=/etc/monitoring/ssh-keys
PROVISIONING_ARTIFACTS_DIR=/opt/monitoring/artifacts/agent
PROVISIONING_KNOWN_HOSTS_DIR=/var/lib/monitoring-provisioner/known-hosts
```

`/etc/monitoring/provisioner.env` only needs the worker-specific path when it differs from the
central value:

```dotenv
PROVISIONING_KNOWN_HOSTS_DIR=/var/lib/monitoring-provisioner/known-hosts
```

The two processes share SQLite. The provisioner runs as `monitoring-provisioner` with supplementary
group `monitoring`; the main unit uses the `monitoring-db-sharing.conf` drop-in (`UMask=0007`). Set
the data directory to mode `2770` and existing database/WAL/SHM files to `0660`. The backups
directory stays mode `0700` owned by `monitoring`. Do not weaken the database to world-readable.

Place dedicated deployment keys in `/etc/monitoring/ssh-keys/` (one file per credential reference,
owned by `monitoring-provisioner`, mode 0600, directory `root:monitoring-provisioner` mode 0750).
OpenSSH rejects group-readable private keys even when the group is correct. Add the corresponding
public keys to the deployment account on target machines with only the sudo rights required for
installation. The worker refuses hosts outside the allowlist, never disables host-key verification,
and requires an administrator-approved SSH fingerprint before a job can start. The main web process
never executes SSH and cannot read the private key.

Start it:

```bash
sudo cp deploy/systemd/monitoring-provisioner.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now monitoring-provisioner
sudo systemctl is-active monitoring monitoring-provisioner
```

If provisioning is disabled, do not start the worker and leave `PROVISIONING_ENABLED=false`.

## 4. Reverse proxy and DNS

Use the examples in `deploy/caddy/Caddyfile` or `deploy/traefik/`. The dashboard and agent ingress
must use different hostnames or ports:

- Dashboard: `monitoring.example.com` → `127.0.0.1:3000` (WebSocket `/ws/dashboard`).
- Agents: `agents.example.com` → `127.0.0.1:3001` (WebSocket `/ws/agent`).

Both need WebSocket upgrade support and timeouts of at least 60 seconds. Forward
`X-Forwarded-Proto` and `X-Real-IP`, and list the proxy address in `TRUSTED_PROXIES`; do not trust
forwarded headers from arbitrary clients.

### Private Tailscale-first deployment

Preferred: expose only the Tailscale interface and do not publish DNS publicly.

1. Put the server and administrators in the tailnet; apply `deploy/tailscale/grants.hujson` as a
   starting policy.
2. Point private DNS at the server's Tailscale IP, or use the MagicDNS name.
3. Use Caddy `tls internal` or a Tailscale-issued certificate (for a `*.ts.net` name) and bind the
   listener to the Tailscale address. A firewall should reject public 3000/3001/443.
4. Set `DASHBOARD_PUBLIC=false`. The application additionally rejects dashboard/API requests from
   non-private addresses unless explicitly made public.

Public HTTPS remains supported: set `DASHBOARD_PUBLIC=true`, rely on application authentication,
and keep `/ws/agent` on the separate agent hostname. Public access increases exposure and should be
a deliberate choice.

## 5. Docker and Dokploy

The image is defined in `deploy/docker/Dockerfile`. Build a multi-architecture image with Buildx:

```bash
docker buildx build --platform linux/amd64,linux/arm64 -f deploy/docker/Dockerfile -t registry.example.com/monitoring:0.2.0 --push .
```

For local Compose, `cd deploy/docker && cp ../../.env.example ../../.env`, edit it, then:

```bash
docker compose up -d app
docker compose --profile provisioning up -d provisioner
```

The app runs as non-root UID 10001, has all capabilities dropped, no host Docker socket, and a
persistent `monitoring-data` volume. The provisioner profile mounts a dedicated SSH key directory
read-only and the same database; it publishes no ports. In Dokploy, create a Compose application
from `deploy/docker/compose.yaml`, set the same environment variables, mount a persistent volume at
`/var/lib/monitoring`, and add the agent artifact directory if SSH provisioning is used. Do not
mount `/var/run/docker.sock` into the monitoring container.

For Dokploy/Traefik labels, adapt `deploy/traefik/docker-labels.yml`. Keep the two hostnames
separate.

## 6. First-run sequence

1. Sign in at the dashboard and enable TOTP under **Settings → Authentication**.
2. Confirm **Settings → General** shows the correct public URL.
3. Add a notification destination and use **Test**.
4. Enroll the monitoring host itself with an agent (manual install).
5. If needed, add provider quota groups and mark accounting interfaces per machine.
6. Configure important systemd services and alert rules.
7. Add a synthetic HTTPS monitor for the dashboard from an external Uptime Kuma instance.
8. Create and verify a backup before relying on the system.

## Agent operations

Uninstall but keep identity/data:

```bash
sudo systemctl disable --now monitoring-agent
sudo rm /etc/systemd/system/monitoring-agent.service /usr/local/bin/monitoring-agent
sudo systemctl daemon-reload
```

Full uninstall including buffered data and the dedicated user:

```bash
sudo deploy/scripts/uninstall-agent.sh --purge
```

Reinstall or rotate credentials on a machine that cannot use SSH:

1. In **Agent deployments → Manual**, create a token with kind **recover**. Recovery tokens are
   bound to an existing machine in the API; for a reinstall select the machine when supported.
2. Run the new install command. The agent keeps its machine identity but receives a fresh machine
   credential; the previous credential is revoked by the server.
3. Confirm the machine returns to **Online** and the old token is marked used.

Existing machine credentials can also be revoked from the machine page (administrators only).

## Speedtest rollout

- Migration `0009` creates the external server registry, per-machine defaults and the extended
  speedtest history columns. It is applied automatically at startup.
- The factory registry is seeded once. Deleting a built-in is permanent until **Restore built-ins**
  or **Reset registry** is used in **Settings → Speedtests**.
- Global settings, per-machine overrides and the registry live in the database, not in environment
  variables. They apply to newly requested tests without restarting the server.
- Automatic port and server fallback requires a Go agent that advertises `speedtest-fallback`
  (0.6.0). Agents still on `0.5.0` receive the legacy single-target payload and run the test
  without fallback. The signed `0.6.0` release is published as `stable` for `amd64` and `arm64`;
  set `AGENT_LATEST_VERSION=0.6.0` (the default in `.env.example`) and update the agents.
- The factory registry is TCP-only. UDP requires an explicitly configured UDP server and a maximum
  bitrate; never run recurring public bandwidth tests.

## Database and files

- `DATABASE_PATH`: SQLite database (WAL mode).
- `BACKUP_DIR`: verified local backups.
- `DATA_DIR`: agent buffer data only exists on monitored machines.
- `AGENT_ARTIFACTS_DIR`: release binaries and signed manifest.
- Static frontend: `STATIC_DIR` (defaults to the built web app).

The process handles SIGTERM/SIGINT, stops background jobs, closes WebSockets, checkpoints WAL and
closes SQLite. The systemd unit allows 30 seconds for this.
