# Provisioning job lifecycle

Provisioning jobs are persisted in `provisioning_jobs` and executed by the
separate provisioner process. The dashboard only observes the persisted state
and cannot execute a step directly.

## States

| State       | Meaning                                                                    |
| ----------- | -------------------------------------------------------------------------- |
| `queued`    | Job is persisted and waiting for a worker lease, or deferred until a time. |
| `running`   | A worker holds the lease and is executing install steps.                   |
| `retrying`  | The worker released an interrupted or transient failure for a later lease. |
| `completed` | Every required step finished and the machine reported telemetry.           |
| `failed`    | A step failed permanently, or the job exceeded its retry budget.           |
| `cancelled` | Cancellation was requested and the worker observed it.                     |

`cancelled` may also be written directly for a job that was still `queued`, because
no worker needs to observe anything in that case.

## Transitions

```text
queued ──lease──> running ──all steps ok──> completed
  │                  │
  │                  ├──step failed────────> failed
  │                  ├──cancelRequested────> cancelled
  │                  └──worker interrupted─> retrying ──lease──> running
  └──cancel request (no worker)──> cancelled
```

`completed`, `failed` and `cancelled` are terminal. Completion and failure
writes are conditional on the job still being `queued`, `running` or
`retrying`, so a late progress or completion message cannot move a terminal
job. Repeated completion messages are no-ops.

## Steps

Each job stores the ordered step list from `modules/provisioning/lifecycle.ts`:
`connect`, `host-key`, `detect`, `systemd`, `privileges`, `artifact`, `identity`,
`install`, `configure`, `service`, `enroll`, `telemetry`. Steps are `pending`,
`running`, `completed`, `failed` or `skipped`; the step detail is redacted before
it is persisted.

The `telemetry` step is what proves the agent actually enrolled and reported.
An installation that returns exit code zero is not considered complete until that
step succeeds.

## Leases and recovery

- A worker claims a job by setting `status = running`, `lease_until` and
  `attempt = attempt + 1` in one conditional update.
- Interrupted workers leave an expired lease. Another worker may reclaim the job
  and records the interruption as `retrying`. The `attempt` column counts leases
  for diagnostics; recovery is bounded by the lease timeout, not by silently
  discarding the job.
- Cancellation is a flag (`cancel_requested`) plus an idempotent terminal update.
  Requesting cancellation twice is safe.
- Duplicate completion is safe: updates are conditional on a non-terminal state.
- Progress writes are ignored once the job is terminal.
- SSH host keys must be approved before a job can use a host. An unapproved or
  changed key is a permanent failure, never a prompt to trust the new key.

## Security boundaries

The provisioner only dispatches the operation allowlist in
`packages/provisioning`; there is no arbitrary command endpoint. SSH runs with
`BatchMode`, strict host-key checking against the approved fingerprint, an
explicit identity file and a finite connect/command timeout. Output is redacted
for enrollment credentials, machine tokens and private keys before persistence
and logging.

The provisioner must run as a separate process from the dashboard server. It may
be disabled entirely; monitoring does not depend on it.
