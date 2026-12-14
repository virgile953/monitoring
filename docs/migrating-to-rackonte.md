# Moving from Monitoring to Rackonte

Rackonte is the product name. A stored installation name remains operator-owned. The sidebar
suppresses the historical generic label and displays a custom name under Rackonte.

## Upgrade without renaming

1. Record the active service definitions, software versions, release trust keys, user/group IDs,
   database path, volumes, backup path, operator artifacts and cache. Verify a consistent database
   backup and separately preserve secrets, environment, signing configuration and service files.
2. Follow [upgrading](upgrading.md) using the existing installation identifiers. Keep monitoring.sqlite,
   /etc/monitoring, /opt/monitoring and /var/lib/monitoring where already used. Preserve environment
   variables, public origin, authentication secrets, encryption keys and machine token pepper.
   Keep the Docker project name and named volumes. Do not rerun enrollment.
3. Verify administrator access, machine IDs, telemetry history, profile assignments, revision
   acknowledgements, network counters, release inventory and enabled workers. Keep the old bundle.
   Follow [rollback](rollback.md) if verification fails.

## Optional native naming

Use bin/rackonte or the supplied rackonte.service for fresh native layouts. The provisioning unit
is rackonte-provisioner.service. The backup worker is a subprocess. There is no separate standalone
backup unit. Legacy launchers and signed artifact filenames remain valid. New shell installations
provide rackonte-agent and rackonte-agent.service aliases for the same monitoring-agent executable
and unit used by SSH provisioning. Keep /etc/monitoring-agent/agent.json and the complete configured
agent data directory including credentials, restrictions and managed cache. Never start both names
as independent units. For existing agents keep the original service and use signed updates.

For an optional manual server move, stop workers and the old unit. Preserve the original tree and
copy the verified database, operator data and secrets into separate persistent locations with
appropriate ownership. Install a verified archive under /opt/rackonte/releases and set current to
the selected version. Configure /etc/rackonte/rackonte.env with explicit paths to the intended
state. Inspect unit sandbox paths and update file ACLs before startup. RACKONTE_LAYOUT=native
opts into /var/lib/rackonte discovery when DATA_DIR and DATABASE_PATH are absent. An existing
/var/lib/monitoring/monitoring.sqlite wins over an empty new root. Two databases block implicit
selection. Explicit paths take precedence. Existing checkout and container defaults stay unchanged.
Disable the old service before starting the new one. Check the same identities and data before
retiring any old paths. Recovery requires the old environment and a schema-compatible database.

See [server updates](server-updates.md) for native coordinator setup (enabled by default in the Rackonte layout).
