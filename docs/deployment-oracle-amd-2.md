# Deployment: oracle-amd-2

This is the live deployment record for `monitoring.vbarbera.com`. It intentionally contains no
secrets.

## Host

- Oracle Cloud AMD VPS, Ubuntu 26.04 LTS, x86-64, 1 GiB RAM (2 GiB swap).
- Public address: `89.168.47.174`.
- Tailscale: `oracle-amd-2.tail5fdf84.ts.net` (`100.102.144.44`).
- Existing Dokploy Traefik is the only public listener (80/443). The monitoring application binds
  only `172.17.0.1:3000` and `172.17.0.1:3001`, so it is reachable from the Traefik container on
  `docker0` and not directly from the internet.

## Services and paths

| Item                     | Value                                                   |
| ------------------------ | ------------------------------------------------------- |
| Application              | `/opt/monitoring`, root-owned, read-only to the service |
| Data                     | `/var/lib/monitoring` (SQLite, WAL, backups)            |
| Configuration            | `/etc/monitoring/monitoring.env` (0640)                 |
| Agent signing public key | `/etc/monitoring/agent-public.pem`                      |
| Server unit              | `monitoring.service`                                    |
| Agent unit               | `monitoring-agent.service`                              |
| Firewall unit            | `monitoring-firewall.service`                           |
| Traefik dynamic file     | `/etc/dokploy/traefik/dynamic/monitoring.yml`           |

`monitoring.service` has an `After/Wants=docker.service` drop-in because its loopback is the Docker
bridge address. `monitoring-firewall.service` inserts narrowly scoped `docker0` INPUT accepts for
ports 3000 and 3001 so the Traefik container can reach the host listeners. Both are enabled at boot.

Bun is installed at `/usr/local/bin/bun` (1.4.5).

## Routing and DNS

Traefik file-provider routers terminate TLS with the existing `letsencrypt` resolver:

- `monitoring.vbarbera.com` → `http://172.17.0.1:3000`, with HSTS/security headers.
- `agents.vbarbera.com` → `http://172.17.0.1:3001`.
- HTTP entrypoints redirect to HTTPS.

OVH DNS has explicit A records for `monitoring` and `agents` pointing to `89.168.47.174`; they take
precedence over the pre-existing wildcard record that still points at the old OVH VPS. If the wildcard
is repurposed, keep these explicit records.

## Agent

The central host monitors itself with the signed stable Go x64 agent (`0.4.0-go.1`):

- Binary `/usr/local/bin/monitoring-agent` (checksum verified against the signed release manifest).
- Config `/etc/monitoring-agent/agent.json`, owned by `monitoring-agent` (`0600`); its directory is
  `0700` so the agent can persist its credential atomically after enrollment.
- Connects locally to `http://172.17.0.1:3001` to avoid relying on the VCN resolver, which cached the
  old wildcard DNS record during deployment. External agents use `wss://agents.vbarbera.com`.
- Docker collection is disabled: the agent is unprivileged and no read-only socket proxy is deployed
  on this host.

## Operations notes

- The dashboard and agent ingress use different hostnames. The generated installer is downloaded from
  the dashboard host but writes `AGENT_PUBLIC_URL` into the agent configuration, so agents connect to
  `agents.vbarbera.com` rather than the dashboard listener.

- The VCN resolver (`169.254.169.254`) lagged the public DNS change; verify public records from an
  external resolver. Do not change the self-agent to the public hostname until it resolves on-host.
- Certificates are valid until 2027-02-27 and renew through the existing HTTP challenge path.
- Provisioning is disabled on this host. Enabling it would require a dedicated provisioner user, key
  directory and allowlist, plus a deployment plan that does not expose host resources to the main
  service.
- Take a verified backup before upgrades and follow [operations.md](operations.md).
