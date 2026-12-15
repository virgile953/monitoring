# Signed release catalog

The distribution catalog is a single static JSON document served from GitHub Pages
(`https://virgile953.github.io/rackonte/release-catalog.json`). Installations fetch it only from
the Rackonte server process; browsers and monitoring agents never contact GitHub.

## Envelope and payload

The envelope remains schema version 1: `schemaVersion: 1`, `payload`, Ed25519 `signature` over the
UTF-8 bytes of `JSON.stringify(payload)`, and optional `signingKeyId`. Signature serialization is
unchanged from earlier releases. The payload has `schemaVersion: 1`, `generatedAt`, `releases`,
and additive optional fields `generation`, `distribution` and `previousGenerationSha256`. Each
entry reuses the existing release schema and adds optional `signingKeyId`, `containerImages`,
`revokedAt` and `revocationReason`. Older installations ignore unknown optional fields; new
installations validate them defensively.

| Field                                                        | Meaning                                                                          |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `component`, `version`, `channel`                            | `server` or `agent`, semver, stable/beta channel consistency                     |
| `releaseId`, `publishedAt`, `sourceRevision`                 | Immutable release identity and source provenance                                 |
| `notes`, `upgradeNotes`, `rollbackNotes`                     | Canonical Markdown release notes used across UI, GitHub Release and catalog      |
| `platforms`, `architectures`, `artifacts`                    | Linux amd64/arm64 artifacts with basename, size, SHA-256 and immutable HTTPS URL |
| `minimumServerVersion`, `protocolRange`, `databaseMigration` | Compatibility and migration metadata                                             |
| `containerImages`                                            | GHCR image, tag, immutable digest, architectures and platform (server releases)  |
| `revokedAt`, `revocationReason`                              | Withdrawal marker; revoked releases are excluded from compatibility resolution   |

The catalog is bounded (server enforces a 1 MiB response limit; maximum 2000 entries; bounded
text field lengths). Publication keeps version-specific entries; full release notes stay within
the existing schema limits. Growth is bounded by entry limit and the explicit revocation/archival
policy. Downloads are version-specific immutable URLs under GitHub Releases or an operator-supplied
signed HTTP/offline source.

## Consistency and replay protection

- Duplicate component/version entries are rejected; immutable artifact changes under an existing
  version are rejected.
- Version regression is rejected unless an explicit deliberate backfill flag is used.
- Replacing an existing artifact with different content/checksum/size is rejected.
- Revoked entries cannot be silently un-revoked in normal merges.
- Every merge increments `payload.generation` and records `previousGenerationSha256` of the
  previous payload.
- Installations persist the last accepted source state and reject stale source rollback where
  feasible; release verification checks signatures against all trusted operator/official public
  keys and validates schema, architecture combinations, checksums, sizes and URLs.
- The final catalog is signed after all URLs, metadata and container digests are finalized and
  published last after remote assets are verified. A failed merge/publication leaves the previous
  catalog available.

## Container metadata

Server releases publish multi-architecture images to GHCR with immutable digest references. Stable
entries record exact version, `major.minor` and `latest` tags; beta entries record exact version
and `beta` only and never `latest`. Agent-only releases do not add or rebuild server images.

## Local catalog generation

`release:catalog merge` verifies an existing catalog signature with the configured signing key,
merges a built release directory, adds GitHub Release URLs (or `--artifact-base-url` for a private
mirror), optionally attaches container digest metadata and writes the signed output. See
[maintainer-releases.md](maintainer-releases.md), [release-publishing.md](release-publishing.md)
and [release-signing.md](release-signing.md).
