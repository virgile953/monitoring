import { z } from 'zod'
import {
  ConfigAppliedMessageSchema,
  MonitoringConfigSnapshotSchema,
} from './agent-configuration.ts'
import {
  AgentCommandResultMessageSchema,
  LatencyReportMessageSchema,
  ServerCommandSchema,
  ServerLatencyPlanSchema,
} from './latency.ts'
import { SpeedtestProgressMessageSchema } from './speedtest.ts'
import {
  AnnouncementSchema,
  CollectorStateSchema,
  ContainerSchema,
  InventorySchema,
  ProcessSampleSchema,
  ServiceSchema,
  TailscaleInfoSchema,
  TelemetrySnapshotSchema,
  UpdatesSchema,
} from './telemetry.ts'

export const HeartbeatMessageSchema = z.object({
  type: z.literal('heartbeat'),
  seq: z.number().int().positive(),
  bootId: z.string().min(1).max(128),
  sessionId: z.string().min(8).max(128),
  sentAt: z.number().int().nonnegative(),
  uptimeSeconds: z.number().int().nonnegative().nullable(),
})
export type HeartbeatMessage = z.infer<typeof HeartbeatMessageSchema>

export const TelemetryMessageSchema = z.object({
  type: z.literal('telemetry'),
  seq: z.number().int().positive(),
  bootId: z.string().min(1).max(128),
  sessionId: z.string().min(8).max(128),
  observedAt: z.number().int().nonnegative(),
  snapshot: TelemetrySnapshotSchema,
})
export type TelemetryMessage = z.infer<typeof TelemetryMessageSchema>

export const TelemetryBatchMessageSchema = z.object({
  type: z.literal('telemetry_batch'),
  bootId: z.string().min(1).max(128),
  sessionId: z.string().min(8).max(128),
  items: z
    .array(
      z.object({
        seq: z.number().int().positive(),
        observedAt: z.number().int().nonnegative(),
        snapshot: TelemetrySnapshotSchema,
      }),
    )
    .min(1)
    .max(120),
})
export type TelemetryBatchMessage = z.infer<typeof TelemetryBatchMessageSchema>

export const InventoryMessageSchema = z.object({
  type: z.literal('inventory'),
  seq: z.number().int().positive(),
  bootId: z.string().min(1).max(128),
  sessionId: z.string().min(8).max(128),
  observedAt: z.number().int().nonnegative(),
  inventory: InventorySchema,
  tailscale: TailscaleInfoSchema.nullable().optional(),
})
export type InventoryMessage = z.infer<typeof InventoryMessageSchema>

export const ContainersMessageSchema = z.object({
  type: z.literal('containers'),
  seq: z.number().int().positive(),
  bootId: z.string().min(1).max(128),
  sessionId: z.string().min(8).max(128),
  observedAt: z.number().int().nonnegative(),
  containers: z.array(ContainerSchema).max(512),
})
export type ContainersMessage = z.infer<typeof ContainersMessageSchema>

export const ServicesMessageSchema = z.object({
  type: z.literal('services'),
  seq: z.number().int().positive(),
  bootId: z.string().min(1).max(128),
  sessionId: z.string().min(8).max(128),
  observedAt: z.number().int().nonnegative(),
  services: z.array(ServiceSchema).max(512),
})
export type ServicesMessage = z.infer<typeof ServicesMessageSchema>

export const UpdatesMessageSchema = z.object({
  type: z.literal('updates'),
  seq: z.number().int().positive(),
  bootId: z.string().min(1).max(128),
  sessionId: z.string().min(8).max(128),
  observedAt: z.number().int().nonnegative(),
  updates: UpdatesSchema,
})
export type UpdatesMessage = z.infer<typeof UpdatesMessageSchema>

export const CollectorStatusMessageSchema = z.object({
  type: z.literal('collector_status'),
  seq: z.number().int().positive(),
  bootId: z.string().min(1).max(128),
  sessionId: z.string().min(8).max(128),
  observedAt: z.number().int().nonnegative(),
  collectors: z.array(CollectorStateSchema).max(32),
})
export type CollectorStatusMessage = z.infer<typeof CollectorStatusMessageSchema>

export const ProcessesMessageSchema = z.object({
  type: z.literal('processes'),
  seq: z.number().int().positive(),
  bootId: z.string().min(1).max(128),
  sessionId: z.string().min(8).max(128),
  observedAt: z.number().int().nonnegative(),
  totalProcessCount: z.number().int().nonnegative(),
  processes: z.array(ProcessSampleSchema).max(160),
})
export type ProcessesMessage = z.infer<typeof ProcessesMessageSchema>

export const ShutdownMessageSchema = z.object({
  type: z.literal('shutdown'),
  seq: z.number().int().positive(),
  bootId: z.string().min(1).max(128),
  sessionId: z.string().min(8).max(128),
  at: z.number().int().nonnegative(),
  reason: z.enum(['service-stop', 'signal', 'manual', 'system']),
})
export type ShutdownMessage = z.infer<typeof ShutdownMessageSchema>

export const CollectorConfigSchema = z.object({
  intervals: z.record(z.string(), z.number().int().positive()).optional(),
  enabledCollectors: z.array(z.string()).optional(),
  monitoredServices: z.array(z.string().max(256)).max(128).optional(),
  accountingInterfaces: z.array(z.string().max(64)).max(32).optional(),
  dockerEnabled: z.boolean().optional(),
  updatesEnabled: z.boolean().optional(),
})
export type CollectorConfig = z.infer<typeof CollectorConfigSchema>

export const AgentMessageSchema = z.discriminatedUnion('type', [
  AnnouncementSchema,
  HeartbeatMessageSchema,
  TelemetryMessageSchema,
  TelemetryBatchMessageSchema,
  InventoryMessageSchema,
  ContainersMessageSchema,
  ServicesMessageSchema,
  UpdatesMessageSchema,
  CollectorStatusMessageSchema,
  ShutdownMessageSchema,
  ProcessesMessageSchema,
  AgentCommandResultMessageSchema,
  LatencyReportMessageSchema,
  SpeedtestProgressMessageSchema,
  ConfigAppliedMessageSchema,
])
export type AgentMessage = z.infer<typeof AgentMessageSchema>

export const ServerHelloSchema = z.object({
  type: z.literal('hello_ok'),
  protocolVersion: z.number().int(),
  serverTime: z.number().int().nonnegative(),
  machineId: z.string(),
  config: CollectorConfigSchema,
  monitoringConfig: MonitoringConfigSnapshotSchema.optional(),
})
export type ServerHello = z.infer<typeof ServerHelloSchema>

export const ServerAckSchema = z.object({
  type: z.literal('ack'),
  ackSeq: z.number().int().nonnegative(),
  serverTime: z.number().int().nonnegative(),
})
export type ServerAck = z.infer<typeof ServerAckSchema>

export const ServerConfigMessageSchema = z.object({
  type: z.literal('config'),
  config: CollectorConfigSchema,
  monitoringConfig: MonitoringConfigSnapshotSchema.optional(),
})
export type ServerConfigMessage = z.infer<typeof ServerConfigMessageSchema>

export const ServerErrorSchema = z.object({
  type: z.literal('error'),
  code: z.enum([
    'protocol_mismatch',
    'invalid_message',
    'rate_limited',
    'machine_mismatch',
    'unauthorized',
    'internal',
  ]),
  message: z.string().max(512),
  fatal: z.boolean(),
})
export type ServerError = z.infer<typeof ServerErrorSchema>

export const ServerRevokedSchema = z.object({
  type: z.literal('revoked'),
  reason: z.string().max(512),
})
export type ServerRevoked = z.infer<typeof ServerRevokedSchema>

export const ServerToAgentMessageSchema = z.discriminatedUnion('type', [
  ServerHelloSchema,
  ServerAckSchema,
  ServerConfigMessageSchema,
  ServerErrorSchema,
  ServerRevokedSchema,
  ServerCommandSchema,
  ServerLatencyPlanSchema,
])
export type ServerToAgentMessage = z.infer<typeof ServerToAgentMessageSchema>

export const AGENT_MESSAGE_MAX_BYTES = 512 * 1024
export const DASHBOARD_MESSAGE_MAX_BYTES = 64 * 1024
export const MAX_RATE_MESSAGES_PER_10S = 400
