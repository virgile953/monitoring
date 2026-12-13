# Security architecture

This application is a privileged infrastructure control plane. Compromise of the dashboard or the
server host is serious. The following boundaries are intentional.

## Dashboard authentication

- Better Auth with secure, HTTP-only session cookies, origin/CSRF checks and rate limiting.
- Public registration disabled. The first administrator is bootstrapped from environment variables.
- TOTP two-factor authentication is supported. The UI exposes enrollment; recovery codes are shown
  once and must be stored offline.
- Administrator and read-only viewer roles. Sensitive operations also require a session younger than
  24 hours.
- A private-network gate rejects dashboard/API requests from non-private addresses when
  `DASHBOARD_PUBLIC=false`. Health, token-gated agent enrollment and downloads are exempt.

Recommended: keep the dashboard on Tailscale, require 2FA for admins, and do not publish the agent
hostname broadly.

Administrators can change their own password from **Settings → Authentication**.
The Better Auth endpoint requires the current password, enforces the configured minimum length and
revokes other sessions after a successful change. The UI does not store the password or write it to
logs. Use a unique passphrase rather than reusing a password from another service.

## Agent authentication

- Each machine gets a unique high-entropy `mch_` credential; only its SHA-256+pepper hash is stored.
- Credentials are scoped to one machine and cannot access `/api/v1` dashboard endpoints.
- Revocation takes effect on the next connection or message.
- Enrollment tokens are `enr_` values, single-use, short-lived (60 s–24 h), stored hashed, optional
  auto-approval, and can be bound to one machine for recovery.
- Unknown agents do not become trusted machines. Manual tokens without auto-approval create a
  pending machine that an administrator must approve.
- Agent local configuration is written mode 0600 and contains only its own credential and server URL.

## Agent hardening

The supported agent is the Go implementation in `apps/agent-go`; the TypeScript agent in
`apps/agent` is legacy and frozen. Both use the same `monitoring-agent` service account and
hardening. Agent release manifests are Ed25519-signed and the server only syncs releases whose
checksums match the signed manifest; the signed Go release is the default download.

The agent configuration and its parent directory are owned by the `monitoring-agent` user with
`0600`/`0700` permissions so the agent can atomically persist its credential after enrollment. It is
the only host path outside the agent data directory writable by the service; systemd `ReadWritePaths`
allows only `/var/lib/monitoring-agent` and `/etc/monitoring-agent`.

The agent runs as `monitoring-agent`, never root. The systemd unit sets `NoNewPrivileges`,
`ProtectSystem=strict`, `ProtectHome`, empty capabilities, a restricted address-family list, a
memory limit and only the two scoped writable paths above. It opens no inbound socket.

Expensive or privileged collectors are optional and fail independently. Docker metrics are disabled
in provisioning defaults because read-only access to a Docker socket is not read-only in effect. If
container monitoring is required, use a narrowly scoped socket proxy that exposes only container
inspect/list/stats endpoints, grant the agent access to that proxy socket, and keep the rest of the
agent hardened. Do not mount the host Docker socket into the central application.

SMART details are currently reported as unavailable rather than obtained by granting broad root
capabilities to the agent.

## SSH provisioning

- A separate process and Unix service account, no inbound listener.
- Explicit `PROVISIONING_ALLOWED_HOSTS` allowlist (exact names or `*.suffix`).
- Dedicated credential references resolve only to files below `PROVISIONING_KEY_DIR`; path traversal
  is rejected.
- Strict host-key checking is always enabled. A scanned fingerprint must be approved by an
  administrator before jobs may use it. `UserKnownHostsFile` is a per-job file containing only the
  approved key; global known hosts are disabled for the job.
- Arguments are structured, commands are fixed by the worker, and user input is validated (no shell
  interpolation or arbitrary command endpoint).
- Jobs are time-bounded, leased, retryable, cancellable, audited and only succeed after authenticated
  telemetry arrives.
- The browser-facing app has no SSH keys and never executes the worker. In Docker the provisioner is
  a separate profile mounting only its key directory and database.

## Application hardening

- Zod validation on every mutation and protocol message.
- WebSocket origin and session validation; separate private agent ingress.
- Message byte limits (512 KiB agent, 64 KiB dashboard), per-connection rate limits, bounded buffers
  and slow-client disconnection.
- Sensitive values (credentials, enrollment tokens, notification secrets, PEMs) are redacted from
  logs and API DTOs. Notification config is encrypted at rest with AES-256-GCM.
- Security headers and CSP in production; API responses are `no-store`.
- Static file serving rejects path traversal.
- SSRF protections for notifications and synthetic monitors: metadata endpoints are blocked,
  redirects are revalidated hop by hop, and private targets require explicit monitor authorization.
- Dependency auditing with `bun audit`; update dependencies deliberately and run the full test suite.

Report a suspected compromise by rotating `BETTER_AUTH_SECRET`, `MACHINE_TOKEN_PEPPER` and
`ENCRYPTION_KEY` only with a recovery plan: changing the pepper invalidates all machine credentials
and the encryption key makes stored notification secrets unreadable. Revoke machine credentials,
revoke sessions, rotate SSH keys and restore from a known-good backup where necessary.

## Reverse proxy trust

`TRUSTED_PROXIES` must list only loopback or the actual proxy addresses. Forwarded headers from
untrusted clients are ignored by the client-IP logic. Never expose the Bun listeners directly to the
public internet; bind them to loopback and let Caddy/Traefik terminate TLS.

## Remote actions

- The dashboard process has no SSH client path and receives no private keys. Only the isolated
  provisioning worker opens SSH connections, using a dedicated credential directory and strict host
  key checking with an ephemeral known-hosts file pinned to the approved fingerprint.
- Every target must be in `PROVISIONING_ALLOWED_HOSTS`; every operation must exist in the typed
  action registry; service/container/backup targets require a second exact authorization record.
- Commands are fixed templates with validated arguments (unit names, immutable container ids,
  UUIDs). There is no arbitrary command, shell, SCP path or interactive terminal endpoint.
- Reboot/shutdown/stop actions require typed confirmation and create maintenance suppression.
- Management host changes clear fingerprint approval, sudo state and capability history.
- Agent commands travel over the authenticated agent socket and are scoped to one machine and a
  short expiry. They cannot be used to run arbitrary commands.
- Agent releases must carry a valid Ed25519 manifest signature, checksum and protocol/architecture
  compatibility. Updates verify a new session and telemetry and retain a rollback path.
