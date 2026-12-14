import type {
  ParsedPortExpression,
  SpeedtestPreviewDTO,
  SpeedtestSettingsDTO,
} from '@monitoring/protocol'

type PortParse = ParsedPortExpression

export type SpeedtestStartValidationInput = {
  preview: SpeedtestPreviewDTO | undefined
  previewError: string | null
  provider: 'external-iperf3' | 'internal-http' | 'custom'
  customHost: string
  customParsed: PortParse
  parsedPorts: PortParse | null
  serverSelection: SpeedtestSettingsDTO['serverSelection']
  serverId: string
  sourceName: string | null
  sourceReason: string | null
  sourceActive: boolean
  downloadDuration: string
  uploadDuration: string
  warmup: string
  streams: string
  reportingInterval: string
  connectionTimeout: string
}

export function validateSpeedtestStart(input: SpeedtestStartValidationInput): string | null {
  const numericLimitsError = (() => {
    if (!input.preview) return null
    const limits = input.preview.settings
    const values = [
      ['Download duration', Number(input.downloadDuration), 1, limits.maxDurationSeconds],
      ['Upload duration', Number(input.uploadDuration), 1, limits.maxDurationSeconds],
      ['Warm-up', Number(input.warmup), 0, 60],
      ['Streams', Number(input.streams), 1, limits.maxStreams],
      ['Reporting interval', Number(input.reportingInterval), 100, 5000],
      ['Connection timeout', Number(input.connectionTimeout), 500, 30000],
    ] as const
    for (const [label, value, minimum, maximum] of values) {
      if (!Number.isInteger(value) || value < minimum || value > maximum) {
        return `${label} must be a whole number between ${minimum} and ${maximum}`
      }
    }
    if (
      Number(input.warmup) >
      Math.min(Number(input.downloadDuration), Number(input.uploadDuration)) - 1
    ) {
      return 'Warm-up must be shorter than the shortest measured direction'
    }
    return null
  })()

  return (
    numericLimitsError ??
    (input.provider === 'custom' && !input.customHost.trim()
      ? 'Enter a custom hostname or IP address'
      : input.provider === 'custom' && !input.customParsed.valid
        ? (input.customParsed.error ?? 'Invalid custom ports')
        : input.parsedPorts && !input.parsedPorts.valid
          ? (input.parsedPorts.error ?? 'Invalid port expression')
          : input.provider === 'external-iperf3' &&
              input.serverSelection === 'manual' &&
              !input.serverId
            ? 'Select a server or use automatic selection'
            : input.previewError
              ? input.previewError
              : input.preview?.reason && !input.preview.canStart
                ? input.preview.reason
                : input.sourceReason
                  ? `${input.sourceName ?? 'The selected machine'} cannot run a speedtest: ${input.sourceReason}`
                  : input.sourceActive
                    ? 'A speedtest is already running on the selected machine'
                    : null)
  )
}
