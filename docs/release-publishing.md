# Release publishing and GitHub activation

The canonical public repository is `virgile953/rackonte` (public, default branch `main`).
Official distribution uses GitHub Releases for immutable binaries, GHCR for container images and
GitHub Pages (`gh-pages` branch) for the signed static catalog:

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
3. Create environments `release-server` and `release-agent`. Require maintainer review for their
   deployment branches/tags where plan permits, and restrict secrets to these environments.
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
6. Enable GitHub Pages from the `gh-pages` branch at `/` after the branch exists (the first
   catalog publication creates it). No existing Pages deployment is overwritten; Pages is
   currently not enabled on this repository.
7. Verify packages permission for `GITHUB_TOKEN` in the release workflow (`packages: write` on
   the publish job only). No long-lived personal access token is required.
8. Verify public anonymous access after the first release using `release-post-verify.yml` or
   `bun run scripts/release-postverify.ts --component server --version <v> --public-key <key> --check-assets`.

Preview and apply the non-secret repository setup with the idempotent helper:

```bash
bun run release:github:setup --dry-run
bun run release:github:setup --apply --confirm   # maintainer approval required
```

The apply mode only creates missing release environments and repository variables; it never
modifies secrets, Pages, visibility, branch protection or existing environments. Secret
provisioning and Pages enabling remain explicit maintainer actions.

## Workflow separation and permissions

| Workflow                  | Trigger         | Permissions                                    | Publication                                |
| ------------------------- | --------------- | ---------------------------------------------- | ------------------------------------------ |
| `ci.yml`                  | push/PR         | `contents: read`                               | none                                       |
| `release-verify.yml`      | PR/push         | `contents: read`                               | none; ephemeral test identity              |
| `release-dry-run.yml`     | manual          | `contents: read`                               | none; ephemeral isolated artifacts         |
| `release-post-verify.yml` | manual          | `contents: read`                               | read-only anonymous verification           |
| `release-server.yml`      | tag `server-v*` | job-scoped `contents/packages/id-token: write` | GitHub Release, GHCR image, signed catalog |
| `release-agent.yml`       | tag `agent-v*`  | job-scoped `contents/id-token: write`          | GitHub Release and signed catalog          |

Both official workflows share the repository-level concurrency group
`release-catalog-publication` with `cancel-in-progress: false`, serializing catalog read/sign/push
and avoiding concurrent server/agent overwrites. Signing secrets are only exposed to the trusted
publication job steps, never to pull requests or dry-run workflows. Untrusted workflow inputs are
passed through environment variables. Tag validation checks shape, exact version match, notes,
signing key trust and trusted default-branch ancestry before building.

Publication order is enforced: build → sign → verify → publish version artifacts → confirm remote
availability and verify downloaded contents → build/push immutable image (server only) → merge
catalog with image digest → sign catalog → push catalog last → anonymously verify remote catalog
and artifact checksums. A failed catalog update leaves the previous valid catalog online. Exact
image version tags are checked before push and are never overwritten; beta images never advance
`latest`; agent-only releases never rebuild server images.

## Catalog branch and Pages

The `gh-pages` branch contains only the signed `release-catalog.json` (and any future static Pages
assets). Each publication checks out the current branch, verifies its signature before merging,
increments `payload.generation`, records `previousGenerationSha256`, signs the finalized catalog
and pushes atomically. Pages propagation can lag; workflows retry anonymous verification and fail
if the served catalog cannot be verified within the bounded window. Recovery from a partial
publication: fix the external cause and re-run the same workflow/tag; version assets are compared
byte-for-byte and existing valid catalog remains served until the new signed catalog is pushed.

## Enabling GitHub Pages (maintainer action)

Pages must be enabled from an existing `gh-pages` branch before the first official tag publication
so post-publication verification succeeds. Only proceed after confirming no existing Pages
deployment exists (`gh api repos/virgile953/rackonte/pages` returns 404). Create an initial empty
publication branch containing only `.nojekyll`, push it, then enable Pages:

```bash
git worktree add --detach /tmp/rackonte-pages
cd /tmp/rackonte-pages
git checkout --orphan gh-pages
git rm -rf .
touch .nojekyll
git add .nojekyll
git commit -m "chore: initialize signed release catalog branch"
git push origin gh-pages
cd -
git worktree remove /tmp/rackonte-pages
gh api -X POST repos/virgile953/rackonte/pages \
  -f build_type=legacy -f 'source[branch]=gh-pages' -f 'source[path]=/'
gh api repos/virgile953/rackonte/pages
```

If the branch is created by a first publication before Pages is enabled, enable Pages afterward
and re-run the same workflow/tag; existing release assets are verified byte-for-byte and the
signed catalog is republished idempotently.

## Public repository readiness

The repository is public. Keep secrets out of tracked files, tags and history; `.gitignore` and
`.dockerignore` cover `.env*` (except documented examples), `*.pem`, `*.key`, SQLite databases,
backups, logs, local agent configs and artifacts. Before pushing tags, run the hygiene checks in
`docs/security.md`/`docs/update-troubleshooting.md`, review generated changes and never commit
rehearsal keys, archives, databases or personal domains. Pull requests run validation without
production secrets. Vulnerability reporting and license selection remain maintainer decisions; see
`SECURITY.md` and `CONTRIBUTING.md`.
