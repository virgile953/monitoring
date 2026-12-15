## Added

- Added `--check-config` CLI option to validate the local `agent.json` and print a non-sensitive configuration summary (server URL, identity status, data directory, collectors and local management state) without starting, enrolling or modifying the agent.

## Compatibility

- Agent version `0.7.0` on the stable channel for Linux AMD64 and ARM64.
- Agent protocol `1`; compatible with Rackonte Server `0.2.1` and existing enrolled machine identities, credentials and local restrictions.
- No database or server/API change is required.

## Upgrade instructions

Download and verify the required Linux AMD64 or ARM64 artifact through the software updates or agent release inventory, then deploy it separately to selected eligible machines using the existing rollout or SSH provisioning workflow. Downloading a release does not deploy any machine. You can verify the binary version with `monitoring-agent --version` and inspect a host configuration safely with `monitoring-agent --check-config --config /etc/monitoring-agent/agent.json`.

## Rollback considerations

Retain the previously verified `0.6.3` agent artifact before rolling out. If needed, use the existing agent rollout rollback workflow to return eligible machines to the retained compatible previous release; machine identity and local configuration are preserved.
