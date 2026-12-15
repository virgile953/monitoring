#!/usr/bin/env bun
import { OFFICIAL_DISTRIBUTION, releaseCatalogUrl } from '../packages/shared/src/distribution.ts'
import { parseCliArgs } from './lib/release.ts'

interface CommandResult {
  stdout: string
  stderr: string
  exitCode: number
}

function run(args: string[]): CommandResult {
  const result = Bun.spawnSync(['gh', ...args], { stdout: 'pipe', stderr: 'pipe' })
  return {
    stdout: result.stdout.toString().trim(),
    stderr: result.stderr.toString().trim(),
    exitCode: result.exitCode ?? 1,
  }
}

function ghJson<T>(args: string[]): T | null {
  const result = run(args)
  if (result.exitCode !== 0) return null
  try {
    return JSON.parse(result.stdout) as T
  } catch {
    return null
  }
}

const { flags } = parseCliArgs(process.argv.slice(2))
if (flags.get('help')) {
  console.log(`Usage: bun run release:github:setup --dry-run
       bun run release:github:setup --apply --confirm
Prepares and inspects GitHub-side release configuration. Never prints secret values.
--dry-run (default) makes no changes. --apply requires --confirm and maintainer approval.`)
  process.exit(0)
}
const apply = Boolean(flags.get('apply'))
const confirmed = Boolean(flags.get('confirm'))
if (apply && !confirmed) {
  console.error('release:github:setup: --apply requires explicit --confirm')
  process.exit(1)
}
const repoInfo = ghJson<{
  nameWithOwner: string
  visibility: string
  defaultBranchRef?: { name: string }
  url: string
}>(['repo', 'view', '--json', 'nameWithOwner,visibility,defaultBranchRef,url'])
if (!repoInfo) {
  console.error('release:github:setup: unable to inspect repository with gh; run `gh auth status`')
  process.exit(1)
}
const repo = repoInfo.nameWithOwner
const [owner, name] = repo.split('/') as [string, string]
const environments = ghJson<{ environments?: Array<{ name: string }> }>([
  'api',
  `repos/${repo}/environments`,
])
const envNames = new Set((environments?.environments ?? []).map((entry) => entry.name))
const secrets = run(['secret', 'list', '--json', 'name'])
const secretNames =
  secrets.exitCode === 0
    ? (JSON.parse(secrets.stdout) as Array<{ name: string }>).map((entry) => entry.name)
    : []
const variables = ghJson<{ variables?: Array<{ name: string; value: string }> }>([
  'api',
  `repos/${repo}/actions/variables`,
])
const varNames = new Set((variables?.variables ?? []).map((entry) => entry.name))
const pages = run(['api', `repos/${repo}/pages`])
const pagesEnabled = pages.exitCode === 0
const pagesInfo = pagesEnabled
  ? ghJson<{ build_type?: string | null; html_url?: string }>(['api', `repos/${repo}/pages`])
  : null
const pagesWorkflowMode = pagesEnabled && pagesInfo?.build_type === 'workflow'
const pagesLegacyConflict = pagesEnabled && !pagesWorkflowMode
const catalogUrl = releaseCatalogUrl({ owner, repository: name })

console.log(`Repository: ${repo}`)
console.log(`Visibility: ${repoInfo.visibility}`)
console.log(`Default branch: ${repoInfo.defaultBranchRef?.name ?? 'unknown'}`)
console.log(`Expected official catalog URL: ${catalogUrl}`)
console.log(`Expected image: ${OFFICIAL_DISTRIBUTION.containerImage}`)
console.log(
  `Expected server artifact URL base: ${OFFICIAL_DISTRIBUTION.releasesUrl}/download/server-v<version>/`,
)
console.log(
  `Required environment secret names: RELEASE_SIGNING_PRIVATE_KEY (per release environment)`,
)
console.log(`Current repository secret names: ${secretNames.join(', ') || '(none)'}`)
console.log('')
const planned: string[] = []
for (const environment of ['release-server', 'release-agent', 'github-pages']) {
  if (!envNames.has(environment)) {
    planned.push(
      `Create environment ${environment} (recommended: require reviewer approval and restrict deployment branches/tags)`,
    )
  } else {
    console.log(`Environment already exists: ${environment} (left unchanged)`)
  }
}
for (const [key, value] of [
  ['OFFICIAL_RELEASE_CATALOG_URL', catalogUrl],
  ['OFFICIAL_RELEASE_REPOSITORY', repo],
  ['OFFICIAL_CONTAINER_IMAGE', OFFICIAL_DISTRIBUTION.containerImage],
] as const) {
  if (!varNames.has(key)) planned.push(`Create repository variable ${key}=${value}`)
  else console.log(`Repository variable already exists: ${key}`)
}
if (environmentNeedsSecret('release-server')) {
  planned.push(
    'Provision RELEASE_SIGNING_PRIVATE_KEY in environment release-server (manual: gh secret set ... --env release-server)',
  )
}
if (environmentNeedsSecret('release-agent')) {
  planned.push(
    'Provision RELEASE_SIGNING_PRIVATE_KEY in environment release-agent (manual: gh secret set ... --env release-agent)',
  )
}
if (!pagesEnabled) {
  planned.push(
    `Create GitHub Pages site in GitHub Actions workflow mode: gh api -X POST repos/${repo}/pages -f build_type=workflow (the gh-pages branch remains persistent catalog storage and is deployed by actions/upload-pages-artifact + actions/deploy-pages; no legacy branch publishing source is configured)`,
  )
} else if (pagesLegacyConflict) {
  console.log(
    `GitHub Pages: currently enabled with build_type=${pagesInfo?.build_type ?? 'unknown'} (legacy branch publishing is not supported by this release architecture; refusing automatic overwrite)`,
  )
} else {
  console.log('GitHub Pages: workflow mode already enabled (left unchanged)')
}
console.log('')
if (!planned.length) {
  console.log('No missing configuration detected.')
}
for (const item of planned) console.log(`${apply ? '[apply]' : '[dry-run]'} ${item}`)
if (!apply) {
  console.log(
    '\nDry run only. Review the plan, provision signing secrets manually, then re-run with --apply --confirm.',
  )
  process.exit(0)
}
if (repo !== `${OFFICIAL_DISTRIBUTION.owner}/${OFFICIAL_DISTRIBUTION.repository}`) {
  console.error('Refusing to apply official configuration to a different repository identity')
  process.exit(1)
}
if (pagesLegacyConflict) {
  console.error(
    'Refusing to apply: existing GitHub Pages configuration is not in GitHub Actions workflow mode. Migrate it manually without overwriting existing content.',
  )
  process.exit(1)
}
let failed = false
for (const environment of ['release-server', 'release-agent', 'github-pages']) {
  if (envNames.has(environment)) continue
  const result = run(['api', '-X', 'PUT', `repos/${repo}/environments/${environment}`])
  if (result.exitCode !== 0) {
    console.error(`Failed creating environment ${environment}`)
    failed = true
  } else {
    console.log(`Created environment ${environment}`)
  }
}
for (const [key, value] of [
  ['OFFICIAL_RELEASE_CATALOG_URL', catalogUrl],
  ['OFFICIAL_RELEASE_REPOSITORY', repo],
  ['OFFICIAL_CONTAINER_IMAGE', OFFICIAL_DISTRIBUTION.containerImage],
] as const) {
  if (varNames.has(key)) continue
  const result = run(['variable', 'set', key, '--repo', repo, '--body', value])
  if (result.exitCode !== 0) {
    console.error(`Failed setting repository variable ${key}`)
    failed = true
  } else {
    console.log(`Set repository variable ${key}`)
  }
}
if (!pagesEnabled) {
  const result = run(['api', '-X', 'POST', `repos/${repo}/pages`, '-f', 'build_type=workflow'])
  if (result.exitCode !== 0) {
    console.error('Failed creating GitHub Pages site in workflow mode')
    failed = true
  } else {
    console.log('Created GitHub Pages site in GitHub Actions workflow mode')
  }
}
if (failed) process.exit(1)
console.log(
  'GitHub configuration applied. Signing secrets, branch protection and repository visibility were not modified automatically; configure environment protections and provision secrets manually.',
)

function environmentNeedsSecret(environment: string): boolean {
  if (!envNames.has(environment)) return true
  const result = run(['secret', 'list', '--env', environment, '--json', 'name'])
  if (result.exitCode !== 0) return true
  try {
    const names = (JSON.parse(result.stdout) as Array<{ name: string }>).map((entry) => entry.name)
    return !names.includes('RELEASE_SIGNING_PRIVATE_KEY')
  } catch {
    return true
  }
}
