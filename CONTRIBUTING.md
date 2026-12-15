# Contributing to Rackonte

Thanks for helping improve Rackonte. The repository is open source and public development follows
the `main` default branch through focused pull requests.

## Development setup

Requirements: Bun (>= 1.3; CI uses 1.4.5), Go (>= 1.23; CI uses 1.27.5), Node compatibility where
needed, SQLite built into Bun, and optionally Docker and Playwright browsers for deeper checks.

```bash
bun install --frozen-lockfile
bun run check          # authoritative pre-commit verification
bun run check:full     # adds race detector and Playwright e2e
bun run test:release   # release engineering tests
bun run release:rehearse
```

Read `AGENTS.md` for architecture, security, protocol compatibility, centralized configuration,
Racky mascot and release engineering guardrails. Add migrations rather than editing applied ones;
update `tests/route-policy.ts` for every route; keep demo-mode guards and
`assertExternalExecutionAllowed` at external execution boundaries; preserve protocol v1
compatibility and the independent native coordinator boundary.

## Pull requests

- Keep changes scoped; preserve unrelated work and existing user data/behavior.
- Add or update automated tests for normal and failure paths.
- Never weaken, skip or disable checks to make a change pass.
- Do not include secrets, private keys, credentials, local `.env` files, rehearsal artifacts,
  databases, archives or personal infrastructure details.
- Use Conventional Commit-style messages where practical; update documentation for behavior changes.
- Do not publish releases, push tags, push to remote branches, publish images or modify production
  infrastructure without explicit maintainer approval and the repository activation process.

## Security and conduct

Report security issues privately as described in `SECURITY.md`, never in public issues. Be
respectful and constructive; see `CODE_OF_CONDUCT.md`. No license has been selected yet, so do not
add license files or change project licensing without maintainer approval.
