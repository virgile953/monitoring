import { z } from 'zod'
import type {
  AvailabilityEventDTO,
  IncidentDTO,
  LatencyCellDTO,
  MachineSummary,
  ProvisioningJobDTO,
} from './dto.ts'
import type { SpeedtestDTO } from './speedtest.ts'
import type { TelemetrySnapshot } from './telemetry.ts'

export interface DashboardHello {
  type: 'hello'
  serverTime: number
  protocolVersion: number
  machineCount: number
}

export interface DashboardSnapshot {
  type: 'snapshot'
  serverTime: number
  machines: MachineSummary[]
  incidents: IncidentDTO[]
}

export interface DashboardTelemetry {
  type: 'telemetry'
  machineId: string
  receivedAt: number
  observedAt: number
  netRxBps: number
  netTxBps: number
  snapshot: TelemetrySnapshot
}

export interface DashboardMachineUpdate {
  type: 'machine.updated'
  machine: MachineSummary
}

export interface DashboardIncidentUpdate {
  type: 'incident.updated'
  incident: IncidentDTO
}

export interface DashboardProvisioningUpdate {
  type: 'provisioning.updated'
  job: ProvisioningJobDTO
}

export interface DashboardEvent {
  type: 'event'
  event: AvailabilityEventDTO
}

export interface DashboardLatencyUpdate {
  type: 'latency.updated'
  cell: LatencyCellDTO
}

export interface DashboardSpeedtestUpdate {
  type: 'speedtest.updated'
  test: SpeedtestDTO
}

export interface DashboardAgentConfigurationUpdate {
  type: 'agent-configuration.updated'
  machineId: string | null
  change:
    | 'desired'
    | 'delivered'
    | 'applied'
    | 'limited'
    | 'rejected'
    | 'reverted'
    | 'capability'
    | 'local'
    | 'retrying'
    | 'out-of-sync'
  status?: string
  revision?: number
}

export interface DashboardPong {
  type: 'pong'
  serverTime: number
}

export interface DashboardError {
  type: 'error'
  code: string
  message: string
}

export type ServerToDashboardMessage =
  | DashboardHello
  | DashboardSnapshot
  | DashboardTelemetry
  | DashboardMachineUpdate
  | DashboardIncidentUpdate
  | DashboardProvisioningUpdate
  | DashboardLatencyUpdate
  | DashboardSpeedtestUpdate
  | DashboardAgentConfigurationUpdate
  | DashboardEvent
  | DashboardPong
  | DashboardError

export const DashboardClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('subscribe'),
    machineIds: z.array(z.string().max(128)).max(200).optional(),
  }),
  z.object({
    type: z.literal('resync'),
  }),
  z.object({
    type: z.literal('ping'),
  }),
])
export type DashboardClientMessage = z.infer<typeof DashboardClientMessageSchema>
