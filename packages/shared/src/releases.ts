import type { ReleaseChannel, ReleaseComponent } from './semver.ts'

export const RELEASE_CATALOG_SCHEMA_VERSION = 1

export interface ReleaseCatalogArtifact {
  id: string
  name: string
  platform: 'linux'
  architecture: 'amd64' | 'arm64'
  checksum: string
  sizeBytes: number
  /** Relative or absolute download location for remote catalogs. */
  url?: string
  /** Local filename for offline/operator supplied catalogs. */
  artifactFile?: string
}

export interface ReleaseProtocolRange {
  minimum: number
  maximum: number
}

export interface ReleaseCatalogEntry {
  component: ReleaseComponent
  version: string
  channel: ReleaseChannel
  releaseId: string
  publishedAt: number
  sourceRevision: string
  notes: string | null
  platforms: string[]
  architectures: Array<'amd64' | 'arm64'>
  artifacts: ReleaseCatalogArtifact[]
  minimumServerVersion: string | null
  protocolRange: ReleaseProtocolRange | null
  databaseMigration: string | null
  upgradeNotes: string | null
  rollbackNotes: string | null
}

export interface ReleaseCatalogPayload {
  schemaVersion: number
  generatedAt: number
  releases: ReleaseCatalogEntry[]
}

export interface ReleaseCatalogEnvelope {
  schemaVersion: number
  payload: ReleaseCatalogPayload
  /** Base64 Ed25519 signature over the UTF-8 bytes of JSON.stringify(payload). */
  signature: string
  signingKeyId?: string
}

export interface DownloadProgress {
  bytesDownloaded: number
  totalBytes: number
  percent: number
}
