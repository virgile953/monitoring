# Security policy

## Supported versions

This project is preparing its first official public release under `virgile953/rackonte`.
Until versioned releases are published, security fixes are made on the current development branch
and the latest released version only. Older snapshots, forks and privately modified builds are not
maintained by the project; their operators are responsible for backporting fixes.

## Reporting a vulnerability

The repository is public. Use GitHub private vulnerability reporting / Security Advisories when
the maintainer has enabled it; otherwise contact the maintainer privately through the contact
mechanism listed on their GitHub profile. Do not send vulnerability details to a public issue,
discussion or pull request. Enabling private vulnerability reporting is part of the release
activation checklist in `docs/release-publishing.md`.

When a private reporting channel is configured, include:

- affected version/commit and deployment mode (`monitoring`, `managed`, `provisioning`, `demo`);
- a concise description of the boundary or behavior affected;
- deterministic reproduction steps using synthetic data and local fixtures;
- potential impact and any suggested fix;
- whether the issue is already public.

Do not include production credentials, private keys, customer data, or access to live infrastructure
in a report. Maintainers will acknowledge receipt, triage the report privately, and coordinate a fix
and disclosure timeline with the reporter. Please allow a reasonable period (for example 90 days)
before public disclosure; a shorter or longer coordinated timeline may be agreed for
high-impact or already-exploited issues.

## Responsible disclosure expectations

- Work only against your own local test fixtures or installations you are authorized to test.
- Do not perform denial-of-service, credential attacks, intrusive scanning of third-party hosts, or
  tests against deployments you do not own.
- Preserve evidence without accessing unnecessary data; redact secrets from reports.
- Do not publish exploit details before a fix or coordinated disclosure date.

## Security update process

Security fixes target the latest public release and current development branch. Release notes and
the repository `docs/security.md` document configuration or migration steps where needed. Secret
rotation guidance is in `docs/secrets.md`; signing key ownership and rotation are in
`docs/release-signing.md`. The project is maintained on a best-effort basis and does not provide a
formal security certification, compliance attestation or guaranteed response SLA.

## Scope

In scope: the monitoring server, dashboard, Go agent, provisioning/backup workers, protocol,
default deployment examples and documented security boundaries. Out of scope: misconfigured
operator infrastructure, unsupported forks, third-party reverse proxies, and vulnerabilities in
optional external services unless reachable through an application boundary.
