## Added

- Agent release packaging and provisioning integration for Linux AMD64 and ARM64.

## Compatibility

- Supports Rackonte agent protocol 1 and compatible server releases.
- Existing enrolled machines keep their local identity, credentials and local restrictions.

## Upgrade instructions

Download and verify the targeted agent architecture first, then deploy it to selected eligible machines through the existing rollout workflow. Deploying to machines remains a separate administrator action.

## Rollback considerations

Retain the previously verified agent artifact before rolling out. Roll back using the existing deployment rollback workflow when the previous release remains compatible with the current server.
