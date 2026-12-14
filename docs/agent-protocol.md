# Agent protocol

The Bun server and the Go agent exchange JSON over two channels:

- **HTTP** for enrollment (`POST /api/v1/agents/enroll`) and artifact download.
- **WebSocket** for every message after enrollment (`/ws/agent`).

The agent always connects outbound. The server never dials an agent.

`packages/protocol/src` is the TypeScript source of truth for validation. The Go types
in `apps/agent/internal/protocol` mirror the wire shape. `bun run test:protocol` builds
server messages through the real TypeScript constructors and Zod encoder, decodes those
bytes with the real Go decoder, and validates real Go-serialized agent messages with the
Zod schemas. Checked-in fixtures remain as stable regression inputs.

## Versioning

Three numbers describe a deployment:

| Value            | Location                                                                    | Meaning                            |
| ---------------- | --------------------------------------------------------------------------- | ---------------------------------- |
| Server version   | root `package.json`                                                         | Application release.               |
| Agent version    | `apps/agent/internal/buildinfo/version.go`                                  | Agent software release.            |
| Protocol version | `packages/shared/src/constants.ts`, `apps/agent/internal/protocol/types.go` | Wire compatibility. Currently `1`. |

The enrollment request and the announcement both carry `protocolVersion`. A server that
does not speak the announced version rejects enrollment with HTTP `409` and
`protocol_mismatch`, or closes an announcement with a fatal `protocol_mismatch` error
(WebSocket close code `4006`). The message names both versions.

Protocol version is not the agent version. A patch or feature release of the agent keeps
protocol `1` unless the wire contract itself changes.

Capabilities are advertised separately in the announcement:

```json
{
  "type": "announce",
  "protocolVersion": 1,
  "agentVersion": "0.6.0",
  "capabilities": ["commands", "latency", "speedtest", "speedtest-fallback", "wol-relay"]
}
```

Capabilities describe optional feature support. They never grant authorization. The
server still checks the session role, machine state and its own configuration before
asking an agent to do anything. Unknown capabilities are ignored. An omitted
`capabilities` field means "legacy agent": the server may use only behaviour that
protocol version 1 made mandatory and must not assume optional features are present.

## Message inventory

All timestamps are Unix milliseconds. Byte counters are cumulative integers. Rates are
bytes per second. CPU, memory and disk percentages are `0..100`.

### Agent to server

| Type                 | Producer | Consumer          | Purpose                                                                                              |
| -------------------- | -------- | ----------------- | ---------------------------------------------------------------------------------------------------- |
| `announce`           | agent    | realtime hub      | Identity, protocol version, capabilities, collectors and interfaces. First message of every session. |
| `heartbeat`          | agent    | realtime hub      | Liveness and uptime.                                                                                 |
| `telemetry`          | agent    | telemetry service | One snapshot. Accepted for completeness; the Go agent sends batches.                                 |
| `telemetry_batch`    | agent    | telemetry service | 1–120 sequence-numbered snapshots.                                                                   |
| `inventory`          | agent    | telemetry service | Hardware and OS inventory.                                                                           |
| `containers`         | agent    | telemetry service | Docker container state, optional.                                                                    |
| `services`           | agent    | telemetry service | systemd unit state.                                                                                  |
| `updates`            | agent    | telemetry service | Pending OS updates.                                                                                  |
| `collector_status`   | agent    | machines service  | Availability and last error per collector.                                                           |
| `processes`          | agent    | telemetry service | Bounded process sample (160 entries maximum). Commands are executable names only.                    |
| `shutdown`           | agent    | realtime hub      | Graceful stop reason.                                                                                |
| `command_result`     | agent    | commands service  | Result of a server command.                                                                          |
| `latency_report`     | agent    | latency service   | Directed probe measurements.                                                                         |
| `speedtest_progress` | agent    | speedtest service | Phase, progress, throughput and attempt history.                                                     |

### Server to agent

| Type           | Producer         | Consumer | Purpose                                                       |
| -------------- | ---------------- | -------- | ------------------------------------------------------------- |
| `hello_ok`     | realtime hub     | agent    | Accepted announcement, server time, initial collector config. |
| `ack`          | realtime hub     | agent    | Acknowledges a sequence number.                               |
| `config`       | realtime hub     | agent    | Live collector configuration update.                          |
| `error`        | realtime hub     | agent    | Protocol or authentication error; `fatal` closes the session. |
| `revoked`      | realtime hub     | agent    | Credential revoked; the agent stops.                          |
| `command`      | commands service | agent    | Refresh, latency or speedtest command with a deadline.        |
| `latency_plan` | latency service  | agent    | Directed probe targets and schedule.                          |

### HTTP

| Message             | Direction      | Notes                                                                                                                    |
| ------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Enrollment request  | agent → server | Token, hostname, OS, arch, agent version, protocol version, optional boot id.                                            |
| Enrollment response | server → agent | Machine id, credential, status (`online` or `pending`), protocol version and a reserved config object (currently empty). |

## Optional and unknown fields

- Zod object schemas are non-strict: unknown fields are stripped, not rejected. This lets
  a newer producer add optional fields without breaking an older consumer.
- Go uses `encoding/json`, which ignores unknown fields by default.
- Required fields are required in both runtimes. A missing required field is rejected.
- `null` and an absent optional field are not interchangeable. The TypeScript schemas
  distinguish `nullable` from `optional`, and the Go types use pointers for nullable
  values. Existing agents must keep sending the documented shape.
- Unknown message _types_ are rejected. Do not send a new type to an old server or agent
  and expect it to be ignored.

## Units and precision

- Timestamps: Unix milliseconds (`int64` in Go, safe integer in JavaScript).
- Durations: milliseconds unless a field name says `Seconds`.
- Throughput: Mbps for speedtest results, bytes per second for interface and disk rates.
- Cumulative counters: unsigned-byte semantics stored in signed 64-bit integers.
- JSON has no integer type. Go `int64` counters above `Number.MAX_SAFE_INTEGER`
  (9,007,199,254,740,991) lose precision when parsed by JavaScript. A byte counter would
  need to exceed 9 PB to reach that boundary, so the current representation is retained.
  Do not convert counters to `float64` or strings without a protocol version change.
- Network counter resets are detected by the server by comparing consecutive snapshots;
  the wire format simply carries the raw cumulative value.

## Bootstrap order

1. Agent posts the enrollment request over HTTP.
2. Server returns a credential. The agent persists it before connecting.
3. Agent opens the WebSocket and sends `announce`.
4. Server validates protocol version, machine identity and credential, then replies
   `hello_ok`. The current server sends an empty config object, so the agent keeps its
   local defaults; a non-empty config is accepted and applied when present.
5. Agent applies any supplied configuration, starts collection loops and begins telemetry.
6. Server acknowledges sequenced messages with `ack`. Telemetry batches are acknowledged
   with the highest sequence number in the batch.

## Contract fixtures

```
packages/protocol/fixtures/
├── server/
│   ├── ws/       server→agent WebSocket messages (checked in)
│   └── http/     enrollment response (checked in)
```

`apps/agent/internal/protocol/contract_test.go` emits representative agent→server
messages from the real Go structs into a temporary directory and parses server messages
with the real Go decoder. `scripts/protocol-test.ts` builds the server→agent messages
with the production constructors in `packages/protocol/src/server-messages.ts`, encodes
them through `ServerToAgentMessageSchema`, and asks Go to decode the results. In the
other direction it validates the emitted agent messages with `AgentMessageSchema`, the
enrollment request with `EnrollmentRequestSchema`, and the remaining checked-in server
fixtures with `ServerToAgentMessageSchema` and `EnrollmentResponseSchema`.

Run it with:

```bash
bun run test:protocol
```

The Go emitter is opt-in through `CONTRACT_AGENT_OUT`; a plain `go test ./...` skips it,
so the Go suite stays read-only on a developer workstation.

## Adding or changing a message

Adding an optional field:

1. Add it as optional or nullable to the Zod schema.
2. Add a pointer or `omitempty` field to the Go struct.
3. Add or extend a fixture.
4. Run `bun run test:protocol`.
5. Document the field and its unit in this file.

Adding a message type:

1. Add the schema and include it in the discriminated union.
2. Add the Go type and, for server→agent messages, a case in `ParseServerMessage`.
3. Add fixtures in both directions.
4. Make consumers tolerate the type being absent from older peers.
5. Run the protocol and Go test suites.

Breaking changes (removing a field, changing a unit, changing a numeric representation,
renaming a type) require a new protocol version and a compatibility window. Never change
the meaning of an existing field in place.

## Live configuration

The Go agent applies `config` messages without restarting:

- Collector intervals: positive values are merged; zero or negative values are ignored
  individually and leave the previous interval in place. A message containing only invalid
  intervals is rejected as a whole.
- Enabled collectors: a present list is replaced, not merged. An explicit empty list
  disables optional collectors; an absent list leaves the local list unchanged.
- Monitored services and accounting interfaces: a present list replaces the local value,
  including an explicit empty list.
- Docker and update collection: a present boolean toggles the feature independently.

Updates are compared semantically with the running configuration. Equal intervals,
equivalent lists in any order, and equal booleans do not restart collection; duplicate
list entries remain significant. Unknown collector names are retained but have no effect.

When an update does change something, the previous collection generation is cancelled and
waited for before the new generation starts, so a stateful collector cannot run
concurrently with its replacement. Old loops also exit on their next tick, so repeated
updates do not accumulate collectors. Heartbeat, snapshot and latency loops are restarted
together with the collectors.

The current server does not emit live `config` updates after the session starts. It sends
an empty config in `hello_ok` and the agent keeps its local defaults. The transport and
agent-side application path are implemented and contract-tested; a server-side settings
publisher is not part of this release. A restart is not required for interval changes
when a config message is delivered. A restart is required when the local configuration
file itself changes (server URL, credentials, data directory), because those values are
read at process start. The dashboard never sends those values in a `config` message.
