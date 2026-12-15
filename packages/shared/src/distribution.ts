/**
 * Canonical official Rackonte distribution identity. Derive URLs from the
 * public GitHub repository rather than from deployment-specific domains.
 */
export const OFFICIAL_DISTRIBUTION = {
  identity: 'rackonte-official',
  owner: 'virgile953',
  repository: 'rackonte',
  defaultBranch: 'main',
  catalogUrl: 'https://virgile953.github.io/rackonte/release-catalog.json',
  githubUrl: 'https://github.com/virgile953/rackonte',
  releasesUrl: 'https://github.com/virgile953/rackonte/releases',
  containerRegistry: 'ghcr.io',
  containerImage: 'ghcr.io/virgile953/rackonte',
  containerNamespace: 'ghcr.io/virgile953',
  pagesUrl: 'https://virgile953.github.io/rackonte/',
} as const

export type OfficialDistribution = typeof OFFICIAL_DISTRIBUTION

export function releaseTagFor(component: 'server' | 'agent', version: string): string {
  return `${component}-v${version}`
}

export function parseReleaseTag(
  tag: string,
): { component: 'server' | 'agent'; version: string } | null {
  const match = /^(server|agent)-v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/.exec(
    tag,
  )
  if (!match) return null
  return { component: match[1] as 'server' | 'agent', version: match[2]! }
}

export function releaseAssetUrl(
  component: 'server' | 'agent',
  version: string,
  assetName: string,
  distribution: Pick<OfficialDistribution, 'releasesUrl'> = OFFICIAL_DISTRIBUTION,
): string {
  return `${distribution.releasesUrl}/download/${releaseTagFor(component, version)}/${encodeURIComponent(assetName)}`
}

export function releaseCatalogUrl(
  distribution: Pick<OfficialDistribution, 'owner' | 'repository'> = OFFICIAL_DISTRIBUTION,
): string {
  return `https://${distribution.owner}.github.io/${distribution.repository}/release-catalog.json`
}

export function containerImageName(
  distribution: Pick<
    OfficialDistribution,
    'containerNamespace' | 'repository'
  > = OFFICIAL_DISTRIBUTION,
): string {
  return `${distribution.containerNamespace}/${distribution.repository.toLowerCase()}`
}
