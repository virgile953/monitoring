export interface AgentSocketData {
  kind: 'agent'
  machineId: string
  credentialId: string
  connectedAt: number
  announced: boolean
  capabilities: string[]
  bootId: string | null
  sessionId: string | null
  lastSeq: number
  windowStart: number
  windowCount: number
  lastPersistedAt: number
  shutdown: boolean
}

export interface DashboardSocketData {
  kind: 'dashboard'
  userId: string
  sessionId: string
  role: string
  subscriptions: Set<string> | null
  connectedAt: number
  windowStart: number
  windowCount: number
}

export type SocketData = AgentSocketData | DashboardSocketData
