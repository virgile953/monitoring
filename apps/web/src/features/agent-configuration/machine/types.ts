import type { MachineConfigurationDTO, MachineConfigurationPreviewDTO } from '@monitoring/protocol'

export interface PreviewEnvelope {
  fingerprint: string
  generatedAt: number
  expiresAt: number
  preview: MachineConfigurationPreviewDTO
  machines: MachineConfigurationPreviewDTO[]
}

export interface UpdateResult {
  configuration: MachineConfigurationDTO
  changed: boolean
  revision?: number | null
  preview?: MachineConfigurationPreviewDTO
}
