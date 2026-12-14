# Versioning and build information

`version.json` at the repository root is the authoritative version manifest. It separates
independently versioned components so a frontend change does not force a new agent build and an
agent collector fix does not force a server release.

| Component                                  | Owner                                                                                                        | Current value           |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------ | ----------------------- |
| Monitoring server and dashboard            | `version.json` → `server`; root/app manifests mirror `0.1.2`; releases may override with an explicit version | `0.1.2`                 |
| Monitoring agent                           | `version.json` → `agent` and `apps/agent/internal/buildinfo/version.go` (source lineage preserved)           | `0.6.3`                 |
| REST API                                   | `version.json` → `api`                                                                                       | `v1`                    |
| Agent protocol                             | `version.json` → `agentProtocol` and `@monitoring/shared` `PROTOCOL_VERSION`                                 | `1`                     |
| Database migration lineage                 | `version.json` → `databaseMigration` and `packages/database/migrations`                                      | `0011_software_updates` |
| Release catalog / artifact manifest schema | `version.json` → `releaseCatalogSchema` / `releaseManifestSchema`                                            | `1`                     |

## Semantic versions

`@monitoring/shared/semver.ts` implements semantic version parsing, ordering, prerelease and build
metadata handling, release channels and component release tags. Versions are compared numerically
and by prerelease identifiers, never lexicographically: `0.9.9 < 0.10.0`,
`1.0.0-beta.2 < 1.0.0-beta.10`, `1.0.0-rc.1 < 1.0.0`, `1.0.0 < 1.0.1`.

Protocol and migration numbers change only when their contracts change, not when software versions
change.

## Release tags and channels

- Server tags: `v0.8.0`, `v0.8.1`, `v0.9.0-beta.1`.
- Agent tags: `agent-v0.6.2`, `agent-v0.7.0`, `agent-v0.7.0-beta.1`.
- Channels: `stable` (stable releases and historical legacy semantics preserved), `beta` (prereleases,
  explicit opt-in) and `legacy` for existing legacy agent releases. Existing legacy artifacts are not
  reclassified as prereleases. Unknown channels are rejected.
- Stable installations do not receive beta releases unless the administrator explicitly opts in.
  Beta installations follow the selected channel; a newer installed prerelease is reported as
  `prerelease_installed` or `newer_version_installed`, not as a reason to downgrade.
- Local packaging accepts explicit `--component`, `--version` and `--channel` parameters and does
  not require a pushed Git tag. Official release builds require a clean working tree; local
  development dry runs are clearly marked non-official.

## Runtime build information

`apps/server/src/build-info.ts` exposes typed build information at authenticated
`GET /api/v1/system/build-info` and in the Software updates overview: application version, Git
commit, build timestamp, channel, release identifier, REST API version, agent protocol compatibility,
current database migration, manifest/catalog schema versions and installation method
(`docker-compose`, `dokploy`, `native-linux`, `development`, `unknown`).

Environment overrides used by built artifacts are `MONITORING_VERSION`, `MONITORING_BUILD_COMMIT`,
`MONITORING_BUILD_TIMESTAMP`, `MONITORING_BUILD_CHANNEL`, `MONITORING_RELEASE_ID`,
`MONITORING_VERSION_FILE` and `INSTALLATION_METHOD`. Development builds are never shown as verified
official releases. Public health endpoints do not expose environment details.
