export const SPEEDTEST_PHASES = [
  'queued',
  'selecting',
  'latency',
  'download',
  'upload',
  'complete',
  'failed',
  'cancelled',
  'timed_out',
  'cancel_requested',
] as const
export type SpeedtestPhase = (typeof SPEEDTEST_PHASES)[number]

export const SPEEDTEST_STATUSES = [
  'queued',
  'running',
  'cancel_requested',
  'completed',
  'failed',
  'cancelled',
  'timed_out',
] as const
export type SpeedtestStatus = (typeof SPEEDTEST_STATUSES)[number]

export const SPEEDTEST_TARGET_KINDS = ['monitoring-server', 'external-iperf3', 'custom'] as const
export type SpeedtestTargetKind = (typeof SPEEDTEST_TARGET_KINDS)[number]

export const SPEEDTEST_MODES = ['iperf3', 'http'] as const
export type SpeedtestMode = (typeof SPEEDTEST_MODES)[number]

/** Agent-reported phases. The terminal phases carry the final result. */
export const SPEEDTEST_AGENT_PHASES = [
  'selecting',
  'latency',
  'download',
  'upload',
  'complete',
  'failed',
  'cancelled',
  'timed_out',
] as const
export type SpeedtestAgentPhase = (typeof SPEEDTEST_AGENT_PHASES)[number]

// ---------------------------------------------------------------------------
// Provider, transport and strategy vocabulary
// ---------------------------------------------------------------------------

/** The provider is the test mechanism; the transport is how iperf3 speaks. */
export const SPEEDTEST_PROVIDER_TYPES = ['external-iperf3', 'internal-http'] as const
export type SpeedtestProviderType = (typeof SPEEDTEST_PROVIDER_TYPES)[number]

export const SPEEDTEST_TRANSPORTS = ['tcp', 'udp'] as const
export type SpeedtestTransport = (typeof SPEEDTEST_TRANSPORTS)[number]

export const SPEEDTEST_DIRECTIONS = ['download', 'upload'] as const
export type SpeedtestDirection = (typeof SPEEDTEST_DIRECTIONS)[number]

export const SPEEDTEST_DIRECTION_MODES = ['both', 'download', 'upload'] as const
export type SpeedtestDirectionMode = (typeof SPEEDTEST_DIRECTION_MODES)[number]

export const SPEEDTEST_IP_VERSIONS = ['auto', '4', '6'] as const
export type SpeedtestIpVersion = (typeof SPEEDTEST_IP_VERSIONS)[number]

export const SPEEDTEST_SERVER_IP_VERSIONS = ['4', '6'] as const
export type SpeedtestServerIpVersion = (typeof SPEEDTEST_SERVER_IP_VERSIONS)[number]

export const SPEEDTEST_SERVER_SELECTION_STRATEGIES = [
  'automatic',
  'manual',
  'highest-capacity',
  'lowest-latency',
  'last-successful',
] as const
export type SpeedtestSelectionStrategy = (typeof SPEEDTEST_SERVER_SELECTION_STRATEGIES)[number]

export const SPEEDTEST_PORT_STRATEGIES = [
  'randomized',
  'sequential',
  'round-robin',
  'last-successful-first',
] as const
export type SpeedtestPortStrategy = (typeof SPEEDTEST_PORT_STRATEGIES)[number]

export const SPEEDTEST_SERVER_CLASSIFICATIONS = ['public', 'trusted-private'] as const
export type SpeedtestServerClassification = (typeof SPEEDTEST_SERVER_CLASSIFICATIONS)[number]

export const SPEEDTEST_ERROR_CODES = [
  'SERVER_BUSY',
  'CONNECTION_REFUSED',
  'CONNECTION_TIMEOUT',
  'HOST_UNREACHABLE',
  'DNS_FAILURE',
  'PROTOCOL_MISMATCH',
  'AUTHENTICATION_REQUIRED',
  'SERVER_REJECTED_PARAMETERS',
  'IPERF3_NOT_INSTALLED',
  'UNSUPPORTED_IPERF3_VERSION',
  'INVALID_CONFIGURATION',
  'TRAFFIC_LIMIT_REACHED',
  'CANCELLED',
  'TEST_TIMEOUT',
  'UNKNOWN_ERROR',
] as const
export type SpeedtestErrorCode = (typeof SPEEDTEST_ERROR_CODES)[number]

/** Failures that justify trying another port on the same server. */
export const SPEEDTEST_RETRYABLE_PORT_CODES: readonly SpeedtestErrorCode[] = [
  'SERVER_BUSY',
  'CONNECTION_REFUSED',
  'CONNECTION_TIMEOUT',
]

/** Failures that justify moving to another server. */
export const SPEEDTEST_RETRYABLE_SERVER_CODES: readonly SpeedtestErrorCode[] = [
  'SERVER_BUSY',
  'CONNECTION_REFUSED',
  'CONNECTION_TIMEOUT',
  'HOST_UNREACHABLE',
  'DNS_FAILURE',
  'PROTOCOL_MISMATCH',
  'SERVER_REJECTED_PARAMETERS',
]

export const SPEEDTEST_ERROR_LABELS: Record<SpeedtestErrorCode, string> = {
  SERVER_BUSY: 'Server busy',
  CONNECTION_REFUSED: 'Connection refused',
  CONNECTION_TIMEOUT: 'Connection timeout',
  HOST_UNREACHABLE: 'Host unreachable',
  DNS_FAILURE: 'DNS failure',
  PROTOCOL_MISMATCH: 'Protocol mismatch',
  AUTHENTICATION_REQUIRED: 'Authentication required',
  SERVER_REJECTED_PARAMETERS: 'Server rejected parameters',
  IPERF3_NOT_INSTALLED: 'iperf3 not installed',
  UNSUPPORTED_IPERF3_VERSION: 'Unsupported iperf3 version',
  INVALID_CONFIGURATION: 'Invalid configuration',
  TRAFFIC_LIMIT_REACHED: 'Traffic limit reached',
  CANCELLED: 'Cancelled',
  TEST_TIMEOUT: 'Test timeout',
  UNKNOWN_ERROR: 'Unknown error',
}

export function isSpeedtestErrorCode(value: unknown): value is SpeedtestErrorCode {
  return typeof value === 'string' && (SPEEDTEST_ERROR_CODES as readonly string[]).includes(value)
}
