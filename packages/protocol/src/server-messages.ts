import type { z } from 'zod'
import type { MonitoringConfigSnapshot } from './agent-configuration.ts'
import {
  type AgentCommandKind,
  type LatencyPlanTarget,
  type ServerCommand,
  ServerCommandSchema,
  type ServerLatencyPlan,
  ServerLatencyPlanSchema,
} from './latency.ts'
import {
  type CollectorConfig,
  type ServerAck,
  ServerAckSchema,
  type ServerConfigMessage,
  ServerConfigMessageSchema,
  type ServerError,
  ServerErrorSchema,
  type ServerHello,
  ServerHelloSchema,
  type ServerRevoked,
  ServerRevokedSchema,
  type ServerToAgentMessage,
  ServerToAgentMessageSchema,
} from './messages.ts'

export type ServerErrorCode = z.infer<typeof ServerErrorSchema>['code']

/**
 * Production constructors for every server-to-agent message. Keeping the wire
 * shape in one place means the runtime and the cross-language contract test
 * exercise the same object construction, rather than a checked-in copy.
 */
export function serverHello(input: Omit<ServerHello, 'type'>): ServerHello {
  return ServerHelloSchema.parse({ type: 'hello_ok', ...input })
}

export function serverAck(ackSeq: number, serverTime: number): ServerAck {
  return ServerAckSchema.parse({ type: 'ack', ackSeq, serverTime })
}

export function serverConfig(
  config: CollectorConfig,
  monitoringConfig?: MonitoringConfigSnapshot,
): ServerConfigMessage {
  return ServerConfigMessageSchema.parse({
    type: 'config',
    config,
    ...(monitoringConfig ? { monitoringConfig } : {}),
  })
}

export function serverError(code: ServerErrorCode, message: string, fatal: boolean): ServerError {
  return ServerErrorSchema.parse({ type: 'error', code, message, fatal })
}

export function serverRevoked(reason: string): ServerRevoked {
  return ServerRevokedSchema.parse({ type: 'revoked', reason })
}

export function serverCommand(input: {
  requestId: string
  command: AgentCommandKind
  payload: Record<string, unknown>
  deadline: number
}): ServerCommand {
  return ServerCommandSchema.parse({ type: 'command', ...input })
}

export function serverLatencyPlan(input: {
  revision: string
  targets: LatencyPlanTarget[]
}): ServerLatencyPlan {
  return ServerLatencyPlanSchema.parse({ type: 'latency_plan', ...input })
}

/** Validates and serializes an outbound server message on the production path. */
export function encodeServerMessage(message: ServerToAgentMessage): string {
  return JSON.stringify(ServerToAgentMessageSchema.parse(message))
}
