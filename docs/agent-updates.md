# Agent release acquisition and deployment

Agent releases are discovered by the Rackonte server through the configured signed catalog. The
server displays the changelog, compatibility, protocol requirements, architecture distribution,
affected machine count and required download sizes. Monitoring agents and browsers never contact
GitHub/release infrastructure.

## Download is separate from deployment

Reviewing an agent release and selecting **Download selected architectures** creates/reuses
artifact download records, downloads the exact selected artifacts with real progress, verifies
size and SHA-256, and registers verified artifacts into `AgentReleaseService` (the existing agent
release inventory). The UI states explicitly:

> Downloading this release will not update any machines.

No machine is modified by downloading. Per-architecture readiness is shown independently; partial
failure of one architecture does not hide ready architectures. Repeated downloads are idempotent
and an existing version identity is never silently replaced with different content. Additional
architectures can be downloaded later from the same release details.

## Deployment and rollback

Deployment remains in the existing **Agents** / **Agent deployments** / **Agent versions**
workflows. The compatibility table shows each machine's installed version, latest compatible
upstream/downloaded version, architecture, online state, protocol compatibility, eligibility
reasons and update/rollback actions. Administrators can preview and deploy to one selected
machine, selected compatible machines, or a canary/batch fleet rollout using the existing
provisioning/rollout services with preview fingerprints, fresh-session authorization, SSH host
policies, allowlists and deployment history. Offline or incompatible machines are never silently
modified; "update when next online" is not implemented (requires a separate safe durable
authorization design) and is documented as a limitation. Rollback uses retained verified previous
artifacts and reports terminal job outcomes after agent reconnect and version verification.

## Reminders and skipped versions

Per-user preferences are stored without a new schema migration (application settings keyed per
user). Users can remind tomorrow, remind in 7 days or skip a release; skipping is per user, keeps
history and manual installation available, never suppresses newer versions or security notices.
Installation-wide update policy remains administrator-controlled. The navbar indicator counts
distinct actionable releases (server release + distinct agent versions), not every affected
machine, and shows downloaded/outdated/failed/incompatible/discovery states separately.
