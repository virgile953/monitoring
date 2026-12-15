# Release publishing and GitHub activation

The canonical public repository is `virgile953/rackonte` (public, default branch `main`).
Official distribution uses GitHub Releases for immutable binaries, GHCR for container images and
GitHub Pages in GitHub Actions deployment mode for the signed static catalog. The `gh-pages`
branch is persistent signed catalog storage; each publication deploys it explicitly with the
official `actions/upload-pages-artifact` and `actions/deploy-pages` actions:

- Catalog: `https://virgile953.github.io/rackonte/release-catalog.json`
- Assets: `https://github.com/virgile953/rackonte/releases/download/<component>-v<version>/<asset>`
- Image: `ghcr.io/virgile953/rackonte`

Anonymous clients need no GitHub account, token, registry credential or maintainer service:
GitHub Release assets and the Pages catalog are public HTTPS endpoints; GHCR image pulls are public
for public packages. Monitoring never depends on availability of these services.

## GitHub configuration checklist

1. Repository identity and visibility verified with `gh repo view --json nameWithOwner,visibility,defaultBranchRef`.
2. Actions enabled with read-only default workflow permissions; pin third-party actions to commit
   SHAs (already pinned in `.github/workflows/`).
3. Create environments `release-server`, `release-agent` and `github-pages`. Require maintainer
   review/protection for their deployment branches/tags where plan permits; restrict
   `RELEASE_SIGNING_PRIVATE_KEY` to the two release environments, never `github-pages`.
4. Provision `RELEASE_SIGNING_PRIVATE_KEY` in both environments after approving key custody. Use:

   ```bash
   gh secret set RELEASE_SIGNING_PRIVATE_KEY --env release-server < /secure/rackonte-release-signing-key.pem
   gh secret set RELEASE_SIGNING_PRIVATE_KEY --env release-agent < /secure/rackonte-release-signing-key.pem
   ```

   Never pass the key on the command line or paste it into logs/issues. The workflow derives the
   public key and fails unless its key ID is active in `config/official-release-keys.json`.
5. Configure repository variables (non-secret):
   `OFFICIAL_RELEASE_CATALOG_URL`, `OFFICIAL_RELEASE_REPOSITORY=virgile953/rackonte`,
   `OFFICIAL_CONTAINER_IMAGE=ghcr.io/virgile953/rackonte`.
6. Configure GitHub Pages in GitHub Actions workflow mode (`build_type=workflow`) with no legacy
   branch publishing source. The `gh-pages` branch is created/maintained as persistent catalog
   storage by the publication workflow; it is not configured as a legacy Pages source because
   commits pushed with `GITHUB_TOKEN` do not trigger legacy branch Pages builds. Inspect the
   current Pages configuration before activation and do not overwrite an existing legacy Pages
   site; the activation helper refuses legacy mode.
7. Verify packages permission for `GITHUB_TOKEN` in the release workflow (`packages: write` on
   the publish job only). No long-lived personal access token is required.
8. Verify public anonymous access after the first release using `release-post-verify.yml` or
   `bun run scripts/release-postverify.ts --component server --version <v> --public-key <key> --check-assets`.

Preview and apply the non-secret repository setup with the idempotent helper:

```bash
bun run release:github:setup --dry-run
bun run release:github:setup --apply --confirm   # maintainer approval required
```

The apply mode creates missing release environments (`release-server`, `release-agent`,
`github-pages`), non-secret repository variables, and a GitHub Pages site in workflow mode only
when Pages is absent; it refuses to overwrite an existing legacy Pages site and never modifies
secrets, visibility, branch protection or existing environments. Secret provisioning and
environment deployment protections remain explicit maintainer actions.

## Workflow separation and permissions

| Workflow                  | Trigger         | Permissions                                                                                  | Publication                                                  |
| ------------------------- | --------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `ci.yml`                  | push/PR         | `contents: read`                                                                             | none                                                         |
| `release-verify.yml`      | PR/push         | `contents: read`                                                                             | none; ephemeral test identity                                |
| `release-dry-run.yml`     | manual          | `contents: read`                                                                             | none; ephemeral isolated artifacts                           |
| `release-post-verify.yml` | manual          | `contents: read`                                                                             | read-only anonymous verification                             |
| `release-server.yml`      | tag `server-v*` | publish job `contents/packages: write`; deploy job `contents: read`, `pages/id-token: write` | GitHub Release, GHCR image, signed catalog, Pages deployment |
| `release-agent.yml`       | tag `agent-v*`  | publish job `contents: write`; deploy job `contents: read`, `pages/id-token: write`          | GitHub Release, signed catalog, Pages deployment             |

Signing secrets are only exposed to the trusted publish job steps, never to pull requests,
dry-run workflows or the Pages deployment job. Untrusted workflow inputs are passed through
environment variables. Tag validation checks shape, exact version match, notes, signing key trust
and trusted default-branch ancestry before building.

Publication order is enforced: build → sign → verify → catalog preflight (immutability/version
progression) → publish version artifacts → confirm remote availability and verify downloaded
contents → build/push immutable image (server only and idempotently reusable only when its OCI
version/revision labels match) → merge catalog with image digest → sign catalog → commit the
signed catalog to `gh-pages` → deploy a Pages artifact built from the latest `gh-pages` branch via
`actions/configure-pages`/`actions/upload-pages-artifact`/`actions/deploy-pages` (deploy-pages waits
for deployment completion) → anonymously verify the deployed catalog and artifact checksums. A
failed catalog commit leaves the previous valid catalog online; a failed Pages deployment is
reported as a workflow failure and the previous live site remains until a successful deployment.
Exact image version tags are immutable and never overwritten; stable aliases advance only for the
newest catalog version because version regression is rejected before image publication; beta
images never advance `latest`; agent-only releases never rebuild server images.

### Concurrency and recovery semantics

GitHub Actions concurrency keeps at most one running and one pending run per concurrency group;
when a second pending run arrives, the older pending run is canceled even with
`cancel-in-progress: false`. The workflows therefore use per-tag workflow concurrency (so closely
spaced server/agent tags do not cancel each other) and do not rely on a shared workflow-level lock
for catalog safety. Instead:

- `scripts/release-catalog-publish.ts` performs optimistic git updates: fetch latest `gh-pages`,
  verify its signature against active trusted keys, validate immutability/version progression,
  merge/sign, commit and non-force push; on non-fast-forward rejection it refetches and retries
  with a fresh generation, preserving all releases. Duplicate identical release retries reuse the
  existing immutable entry instead of rewriting it.
- The Pages deploy job uses a dedicated `release-pages-deployment` concurrency group and always
  checks out the latest `gh-pages` commit at deployment time. If a pending deploy is superseded by
  a newer run, the newer deploy publishes the latest branch containing every committed release.
  Running deploys are not canceled by pending arrivals.
- If catalog commit succeeded but Pages deployment failed/was superseded, re-running the same
  release tag/workflow reuses identical assets/image, sees the immutable catalog entry, skips a
  redundant catalog rewrite, and redeploys/verifies the latest `gh-pages` content.

## Catalog branch and Pages deployment architecture

The `gh-pages` branch is persistent signed catalog storage containing `release-catalog.json` and
`.nojekyll` (no GitHub-injected legacy branch build is expected). Each publication verifies the
existing branch catalog signature with active trusted public keys, increments `payload.generation`,
records `previousGenerationSha256`, preserves unrelated server/agent entries, rejects immutable
artifact/container/metadata changes, signs the finalized catalog and pushes with optimistic
non-fast-forward retries.

The deploy job then checks out the latest `gh-pages` branch into a static directory, removes git
metadata, runs `actions/configure-pages`, uploads via `actions/upload-pages-artifact`
(`include-hidden-files: true` so `.nojekyll` is preserved), runs `actions/deploy-pages` which polls
until the deployment succeeds or fails/times out, and then verifies the anonymously accessible
catalog, signature and artifact downloads. Actions are pinned to reviewed immutable commit SHAs:
`configure-pages` `45bfe0192ca1faeb007ade9deae92b16b8254a0d` (v6.0.0),
`upload-pages-artifact` `fc324d3547104276b827a68afc52ff2a11cc49c9` (v5.0.0) and `deploy-pages`
`368f82528645a54fb793d4d04e342629a3f51346` (v5.0.1). No personal access token is used.

### Enabling GitHub Pages (maintainer action, currently not executed)

After confirming no existing legacy Pages site would be overwritten
(`gh api repos/virgile953/rackonte/pages` returns 404), either run
`bun run release:github:setup --apply --confirm`, or configure workflow mode explicitly:

```bash
gh api -X POST repos/virgile953/rackonte/pages -f build_type=workflow
gh api repos/virgile953/rackonte/pages
```

Then add protection to the `github-pages` environment and verify `build_type` is `workflow`. Do not
configure a legacy branch publishing source. The first publication creates or updates
`gh-pages` with the signed catalog, deploys it through the Pages Actions job, and verifies the
remote result; if Pages is enabled after a tag run, re-run the same workflow/tag to recover.

## Public repository readiness

The repository is public. Keep secrets out of tracked files, tags and history; `.gitignore` and
`.dockerignore` cover `.env*` (except documented examples), `*.pem`, `*.key`, SQLite databases,
backups, logs, local agent configs and artifacts. Before pushing tags, run the hygiene checks in
`docs/security.md`/`docs/update-troubleshooting.md`, review generated changes and never commit
rehearsal keys, archives, databases or personal domains. Pull requests run validation without
production secrets. Vulnerability reporting and license selection remain maintainer decisions; see
`SECURITY.md` and `CONTRIBUTING.md`.
