## Added

Rackonte 0.2.0 introduces the Racky mascot system across login, the sidebar, software updates and empty states, local appearance preferences including reduced and static motion, the development-only /dev/racky playground, and refreshed Rackonte favicon and branding assets.

## Fixed

It also fixes the Overview filters layout by wrapping filter controls in CardContent.

## Compatibility

- Server version 0.2.0, agent protocol 1 and database migration `0011_software_updates`.
- Agent versions remain independent from the server version.

## Upgrade instructions

Create and verify a SQLite backup before replacing the server. For Docker Compose or Dokploy, pin the target image and redeploy using the existing persistent volumes and environment. For native installations, replace application files while preserving `/var/lib/rackonte`, environment and secrets, restart the service and verify `/api/v1/ready` and the running version. Database migrations run at startup.

## Rollback considerations

Restore the verified pre-upgrade database backup before starting an older server if a newer schema migration was applied. Agent rollback uses retained signed artifacts and the existing rollout rollback workflow.
