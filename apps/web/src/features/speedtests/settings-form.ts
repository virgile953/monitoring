import type {
  SpeedtestServerDTO,
  SpeedtestServerInput,
  SpeedtestSettingsDTO,
} from '@monitoring/protocol'

export function validateSettings(
  settings: SpeedtestSettingsDTO,
  servers: Pick<SpeedtestServerDTO, 'id'>[],
): string | null {
  if (
    settings.transport === 'udp' &&
    (settings.maxAggregateBitrateMbps === null || settings.maxAggregateBitrateMbps <= 0)
  ) {
    return 'UDP requires an explicit maximum aggregate bitrate.'
  }
  if (
    settings.provider === 'external-iperf3' &&
    settings.serverSelection === 'manual' &&
    !settings.preferredServerId
  ) {
    return 'Manual server selection requires a preferred server.'
  }
  if (
    settings.preferredServerId &&
    !servers.some((server) => server.id === settings.preferredServerId)
  ) {
    return 'The preferred server no longer exists; choose another or use automatic selection.'
  }
  if (settings.downloadDurationSeconds > settings.maxDurationSeconds) {
    return 'Download duration cannot exceed the maximum duration.'
  }
  if (settings.uploadDurationSeconds > settings.maxDurationSeconds) {
    return 'Upload duration cannot exceed the maximum duration.'
  }
  if (settings.streams > settings.maxStreams) {
    return 'Streams cannot exceed the maximum streams limit.'
  }
  if (settings.retry.maxRetryDelayMs < settings.retry.minRetryDelayMs) {
    return 'The maximum retry delay must be greater than or equal to the minimum.'
  }
  if (settings.highBandwidthThresholdBytes > settings.maxEstimatedTrafficBytes) {
    return 'The confirmation threshold cannot exceed the maximum estimated traffic.'
  }
  return null
}

export function toServerInput(server: SpeedtestServerDTO): SpeedtestServerInput {
  return {
    id: server.id,
    name: server.name,
    provider: server.provider,
    host: server.host,
    portExpression: server.portExpression,
    transports: server.transports,
    country: server.country,
    city: server.city,
    region: server.region,
    capacityMbps: server.capacityMbps,
    ipVersions: server.ipVersions,
    directions: server.directions,
    maxDurationSeconds: server.maxDurationSeconds,
    maxStreams: server.maxStreams,
    maxBitrateMbps: server.maxBitrateMbps,
    priority: server.priority,
    enabled: server.enabled,
    classification: server.classification,
    documentationUrl: server.documentationUrl,
    notes: server.notes,
  }
}

export function emptyServer(servers: Pick<SpeedtestServerDTO, 'priority'>[]): SpeedtestServerInput {
  const maxPriority = servers.reduce((maximum, server) => Math.max(maximum, server.priority), 0)
  return {
    id: '',
    name: '',
    provider: 'external-iperf3',
    host: '',
    portExpression: '5200-5209',
    transports: ['tcp'],
    country: 'FR',
    city: null,
    region: null,
    capacityMbps: null,
    ipVersions: ['4'],
    directions: ['download', 'upload'],
    maxDurationSeconds: null,
    maxStreams: null,
    maxBitrateMbps: null,
    priority: maxPriority + 10,
    enabled: true,
    classification: 'public',
    documentationUrl: null,
    notes: null,
  }
}
