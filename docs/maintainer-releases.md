# Maintainer release guide

Rackonte server and agent releases are independent components in `version.json`. A server release
never bumps the agent version and an agent release never bumps the server, API or agent protocol
version. The canonical official distribution identity is derived from the public repository
`virgile953/rackonte` in `packages/shared/src/distribution.ts`.

## Prepare a release

Run preparation from a clean working tree on the trusted default branch:

```bash
bun run release:prepare server patch
bun run release:prepare server minor
bun run release:prepare server 0.3.0-beta.1
bun run release:prepare agent patch
bun run release:prepare agent 0.7.0
bun run release:prepare agent patch --dry-run
```

Preparation validates semantic version progression, channel compatibility, existing local and
remote tags, version manifest consistency with the latest database migration and agent protocol,
unrelated uncommitted changes and existing release notes. It changes only the selected component
in `version.json` and creates an editable draft under `release-notes/<component>-<version>.md`
when one does not exist. It never commits, tags, pushes, signs, publishes or contacts a production
registry.

Edit the generated notes before review. Remove the draft marker and all `TODO`/`TBD`/`{{...}}`
template markers. Notes must explain upgrade steps (and for server releases mention backup or
database/installation impact); empty optional sections may be deleted. The same notes file is used
by GitHub Releases, the signed catalog, release details and the dashboard.

## Validate, doctor and build locally

```bash
bun run release:doctor
bun run release:validate --tag server-v0.2.1
bun run release:validate --tag agent-v0.6.4
bun run release:build --component server --version 0.2.1 --channel stable --output /tmp/rackonte-release
bun run release:verify /tmp/rackonte-release --public-key /path/to/official-public.pem --require-official
```

`release:doctor` reports repository identity, GitHub authentication, available tools, signing
key presence (never values), embedded official public keys, notes, catalog/image configuration and
Pages guidance. `release:validate` checks tag syntax, exact component version match, channel,
notes and manifest consistency; with `--release <dir>` it also verifies a built release set.

Production builds accept `RELEASE_SIGNING_PRIVATE_KEY` as an environment variable or file path via
`--signing-key <file>`; the contents are never placed in command arguments or logs. Ephemeral test
keys are restricted to `release:dry-run` and explicit development builds (`--allow-dirty`) and are
labelled non-official. Official builds contain `RELEASE.json` with `official: true` and embed
`config/official-release-keys.json` as `official-distribution.json`.

## Generate the production signing identity (maintainer approval required)

Do not run this until the maintainer approves key ownership and custody:

```bash
bun run release:keygen --out /secure/path/rackonte-release-signing-key.pem
```

The command writes a new Ed25519 private key with restrictive permissions and never prints it. It
prints the public key JSON entry and the `gh secret set` command using file redirection. Commit
only the public key entry to `config/official-release-keys.json` (active status); store the private
key as the `RELEASE_SIGNING_PRIVATE_KEY` secret in both GitHub environments `release-server` and
`release-agent`. Never commit a private key, `.pem` file or generated artifact.

## Publish through GitHub Actions

Release Git tags are ordinary annotated tags (`git tag -a`). The Ed25519 release
signing key (`~/keys/rackonte-release-key.pem` or `RELEASE_SIGNING_PRIVATE_KEY`) signs release
artifacts/catalogs inside the workflow; it is not a GPG key and is not used with `git tag -s`.
GPG or SSH-signed Git tags are optional if you have a configured signing key for Git.

Official tags are strictly:

- `server-v<semver>` (for example `server-v0.2.1` or `server-v0.4.0-beta.1`)
- `agent-v<semver>` (for example `agent-v0.6.4` or `agent-v0.8.0-beta.1`)

A tag push starts the corresponding publication workflow. The workflow validates that the tag
matches `version.json` and release notes, that the commit belongs to the trusted default branch,
that signing material exists and matches an active embedded public key, then runs quality gates,
builds both Linux architectures, verifies signed artifacts, publishes immutable GitHub Release
assets, pushes the multi-architecture GHCR image for server releases, merges and signs the
persistent catalog with a repository-wide concurrency lock, publishes the catalog last to the
`gh-pages` branch and anonymously verifies the published catalog and asset digests. Missing
signing material fails closed; production workflows never fall back to ephemeral keys.

`bun run release:publish --tag server-v0.2.1 --release <dir>` prints the publication plan and
validates commit/version/tag, but intentionally does not execute remote publication; use the
official tag workflow after activation. Push a tag only when the maintainer has approved release.

### First official server release

```bash
# after the implementation is reviewed and merged, signing key is provisioned and Pages is enabled
bun run release:prepare server patch
# edit release-notes/server-<version>.md, run checks, commit the preparation
bun run release:validate --tag server-v<version>
git tag -a server-v<version> -m "Rackonte Server <version>"
git push origin server-v<version>
```

### First official agent release

```bash
bun run release:prepare agent patch
# edit release-notes/agent-<version>.md, run checks, commit the preparation
bun run release:validate --tag agent-v<version>
git tag -a agent-v<version> -m "Rackonte Agent <version>"
git push origin agent-v<version>
```

Do not manually create or edit the Pages catalog or replace immutable release assets. Failed
publication can be retried from the same tag: existing release assets are compared byte-for-byte
and preserved; the catalog is only advanced after remote artifacts verify.

## Revoking and rolling back a release

Revoke a bad release without deleting history by updating the signed catalog:

```bash
RELEASE_SIGNING_PRIVATE_KEY_FILE=/secure/key.pem \
  bun run release:catalog revoke --catalog release-catalog.json \
  --component server --version 0.2.1 --reason "regression in startup readiness"
```

The revoked entry remains in the catalog with `revokedAt`/`revocationReason`, is skipped by
compatibility resolution and cannot be silently un-revoked. Publish the regenerated signed catalog
to `gh-pages` through a controlled maintainer commit/PR after verifying with
`release-postverify.ts`. Restoring an older catalog generation requires the explicit
`--allow-restore-generation` flag and is an operator recovery decision; monotonic generation and
`previousGenerationSha256` protect installations from silent signed-catalog replay.

## Focused builds and private forks

`release:build --component agent` builds only Go agent binaries; no server release or container
image is required. `release:build --component server` builds server archives and does not change
`version.json`. Forks must change their distribution identity, keys, catalog URL/repository and
container namespace to their own; they cannot publish releases trusted by official Rackonte
installations. Operator-supplied catalogs and keys remain supported through
`RELEASE_CATALOG_PUBLIC_KEY` / custom HTTP source.
