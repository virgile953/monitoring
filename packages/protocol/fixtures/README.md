# Protocol fixtures

Canonical JSON shared by the Bun server and the Go agent.

- `server/ws/` — server→agent WebSocket messages. Go decodes every file with its real
  `ParseServerMessage`; TypeScript validates every file with `ServerToAgentMessageSchema`.
- `server/http/` — enrollment response. TypeScript validates it with
  `EnrollmentResponseSchema`.
- Agent→server messages are not stored here: `apps/agent/internal/protocol/contract_test.go`
  serializes them from the real Go structs into a temporary directory, and
  `scripts/protocol-test.ts` validates the result with `AgentMessageSchema`.

Fixtures are deterministic and contain only documentation-safe values. Keep them small;
they exist to pin the wire shape, not to model every possible payload.

Run the full contract suite with:

```bash
bun run test:protocol
```

See [docs/agent-protocol.md](../../../docs/agent-protocol.md) for field semantics and the
compatibility policy in [docs/agent-compatibility.md](../../../docs/agent-compatibility.md).
