# Official Rackonte distribution

Official Rackonte releases are identified by the repository identity
`virgile953/rackonte`, the embedded distribution identity `rackonte-official`, the official
catalog URL, embedded trusted public keys (`config/official-release-keys.json`) and
`RELEASE.json` metadata with `official: true` and matching distribution identity. A matching
version string alone never makes a build official.

Official server archives and container images include the official catalog URL and trusted public
keys once those keys are provisioned and committed. New official installations therefore default
to update discovery enabled, official source selected, stable server/agent channels, automatic
checks enabled every six hours with startup jitter and retry backoff, while automatic artifact
download and automatic installation remain disabled. Existing installations keep their stored
preferences. Without official metadata/keys, builds do not silently contact the official service;
they use local/configured sources and the dashboard reports the effective source and trust state.

## Installation types and update capability

| Installation                                                           | Discovery                                                       | Server replacement                                    | Notes                                                                    |
| ---------------------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------ |
| Official native Linux systemd, coordinator `dashboard-approved` policy | Official catalog + custom/offline supported                     | In-app prepare/review/backup/activate/verify/recover  | Primary one-click target; administrator fresh session approval required  |
| Native Linux systemd with `manual` policy or legacy `approval.json`    | Supported                                                       | Operator-staged approval remains supported            | Documented migration to policy in [server-updates.md](server-updates.md) |
| Docker Compose                                                         | Official/custom catalog, release notes, immutable image digests | Manual `docker compose pull/up` guidance              | No Docker socket in application; see [docker.md](docker.md)              |
| Dokploy                                                                | Official/custom catalog, release notes                          | Provider redeploy guidance via `DEPLOYMENT_ADMIN_URL` | No provider credentials stored                                           |
| Development/unknown                                                    | Local/configured sources only                                   | Manual guidance                                       | Never claims official status                                             |
| Private fork/self-hosted source                                        | Operator key/URL or offline files                               | Per operator policy                                   | Forks trust their own keys only                                          |

## Guarantees and boundaries

Monitoring remains operational without release infrastructure. Checks are non-blocking, use
conditional HTTP requests (ETag/Last-Modified), bounded timeouts/size/redirects, persist
source-specific verified state, back off on failures bounded to 24 hours and never overlap. Stale
catalog data is labelled; "up to date" is not shown when no reliable catalog exists. Offline and
disabled modes prevent remote requests. Automatic downloads respect configured component, source,
channel and compatibility and never install anything. Custom signed HTTP catalogs, offline
operator artifact import and private distributions remain supported without official keys.
