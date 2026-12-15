# Update sources and offline operation

An installation remains functional without the official project infrastructure. Support includes
offline operation, locally supplied signed artifacts, private release sources, independently signed
custom builds/fork distributions, and disabled update discovery. The project maintainer is not a
mandatory operational dependency.

## Local operator artifacts

Place a signed operator release layout under `AGENT_ARTIFACTS_DIR` (default
`artifacts/agent`) using the existing signed `manifest.json` plus artifact files, or a signed
`release-catalog.json` for server/agent catalogs. In Docker Compose mount this directory read-only
at `/opt/monitoring/artifacts/agent` and keep the separate writable cache volume
`monitoring-artifact-cache` for server-managed verified downloads. Import validates checksums,
sizes, signatures, filenames and metadata before making releases available; failed imports preserve
previously verified releases. `POST /api/v1/software-updates/import-local` (admin, fresh session)
triggers validation/import; the Releases & cache tab provides the **Import local signed artifacts**
action.

## Configured signed HTTP catalog

Set **Active release source** to `Configured signed HTTP catalog` and provide the absolute catalog
URL. The catalog is a JSON envelope (`schemaVersion: 1`, `payload`, Ed25519 `signature` over the
UTF-8 `JSON.stringify(payload)` bytes; optional `signingKeyId`). Configure the trusted operator
public key with `RELEASE_CATALOG_PUBLIC_KEY` (inline PEM or file path) or `AGENT_SIGNING_PUBLIC_KEY`.
HTTPS is required in production unless the explicit test-only `UPDATE_ALLOW_INSECURE_HTTP=true`
override is set; URLs with embedded credentials are rejected. Redirects are bounded (3) and
credentials are never forwarded to different origins. Provider requests are consolidated in the
server with timeouts, bounded response size, conditional ETag/Last-Modified requests and retry-safe
failure handling. Provider outage preserves the last verified catalog and never blocks monitoring,
authentication, history or deployments. Request metadata contains no machine inventory or
identifying telemetry.

## Official source and private forks

Official Rackonte builds embed the distribution identity, catalog URL
(`https://virgile953.github.io/rackonte/release-catalog.json`) and active official public keys
from `config/official-release-keys.json` (`official-distribution.json` inside the archive/image).
The catalog itself can never replace the trust root; public keys are operator/official-build
controlled. Development builds, forks and installations without official metadata do not contact
the official service. Operators can override the source with `OFFICIAL_RELEASE_SOURCE_URL` and
`RELEASE_CATALOG_PUBLIC_KEY`, use a custom signed HTTP catalog, private mirror or offline local
imports. Forks sign their own catalogs with independent Ed25519 identities and never inherit the
ability to publish releases trusted by official installations. See
[official-distribution.md](official-distribution.md) and [release-signing.md](release-signing.md).

## Offline mode

Enabling offline mode (or `UPDATE_OFFLINE=true`) prevents remote requests while preserving the last
verified catalog, local imports and read-only operator artifacts. The dashboard shows an offline
banner and disables remote check actions. Locally supplied signed releases can be copied to the
operator directory and imported without internet access. An installation with discovery disabled or
no source configured continues monitoring normally.

## Environment configuration

See [configuration.md](configuration.md) for `ARTIFACT_CACHE_DIR`, `RELEASE_CATALOG_PUBLIC_KEY`,
`UPDATE_SOURCE_URL`, `UPDATE_SOURCE_NAME`, `UPDATE_OFFLINE`, `UPDATE_ALLOW_INSECURE_HTTP`,
`OFFICIAL_RELEASE_SOURCE_URL`, `DEPLOYMENT_ADMIN_URL` and `INSTALLATION_METHOD`. Environment source
and offline settings take precedence over dashboard-managed settings and are shown as environment
overrides in the UI; trusted keys remain environment-owned.
