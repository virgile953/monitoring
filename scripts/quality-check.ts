#!/usr/bin/env bun
/**
 * Lightweight architecture guardrails (Phase 6.5H).
 *
 * These checks target violations that TypeScript cannot express:
 * - circular runtime imports
 * - frontend code reaching into server/database implementation
 * - pure packages importing the application
 * - production code importing test-only helpers
 * - legacy TypeScript-agent directories reappearing
 * - HTTP routes without an explicit authorization policy
 *
 * The route check delegates to the canonical inventory test so there is only
 * one policy table. This is not a general architecture framework.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dir, '..')
const IGNORED = new Set(['node_modules', 'dist', 'build', '.git', 'coverage', '.demo'])

interface SourceFile {
  path: string
  relative: string
  imports: ImportRef[]
}

interface ImportRef {
  specifier: string
  runtime: boolean
}

interface Failure {
  check: string
  message: string
}

const failures: Failure[] = []
const notes: string[] = []

function isProductionSource(relative: string): boolean {
  if (!/\.(ts|tsx)$/.test(relative)) return false
  if (/\.(test|spec)\.(ts|tsx)$/.test(relative)) return false
  if (relative.startsWith('tests/') || relative.includes('/tests/')) return false
  if (relative.startsWith('scripts/')) return false
  return relative.startsWith('apps/') || relative.startsWith('packages/')
}

function walk(directory: string, out: string[] = []): string[] {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (IGNORED.has(entry.name)) continue
    const absolute = path.join(directory, entry.name)
    if (entry.isDirectory()) walk(absolute, out)
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(absolute)
  }
  return out
}

function importRefs(source: string): ImportRef[] {
  const refs: ImportRef[] = []
  const patterns: Array<{ regex: RegExp; runtime: (match: RegExpMatchArray) => boolean }> = [
    { regex: /^\s*import\s+(?!type\b)([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/gm, runtime: () => true },
    { regex: /^\s*import\s+type\b[\s\S]*?from\s+['"]([^'"]+)['"]/gm, runtime: () => false },
    // Side-effect imports (import './x.ts')
    { regex: /^\s*import\s+['"]([^'"]+)['"]/gm, runtime: () => true },
    { regex: /^\s*export\s+(?!type\b)[\s\S]*?from\s+['"]([^'"]+)['"]/gm, runtime: () => true },
    { regex: /^\s*export\s+type\b[\s\S]*?from\s+['"]([^'"]+)['"]/gm, runtime: () => false },
    { regex: /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g, runtime: () => true },
  ]
  for (const { regex, runtime } of patterns) {
    for (const match of source.matchAll(regex)) {
      const specifier = match[match.length - 1]
      if (specifier) refs.push({ specifier, runtime: runtime(match) })
    }
  }
  return refs
}

function resolveLocal(from: string, specifier: string): string | null {
  let base: string | null = null
  if (specifier.startsWith('.')) {
    base = path.resolve(path.dirname(from), specifier)
  } else if (specifier.startsWith('@/')) {
    if (!from.startsWith(path.join(ROOT, 'apps/web'))) return null
    base = path.resolve(ROOT, 'apps/web/src', specifier.slice(2))
  } else if (specifier.startsWith('@monitoring/')) {
    const [packageName, ...rest] = specifier.split('/')
    const packageDir = path.join(ROOT, 'packages', packageName.replace('@monitoring/', ''), 'src')
    if (!existsSync(packageDir)) return null
    base = rest.length ? path.join(packageDir, ...rest) : path.join(packageDir, 'index')
    if (rest.length && !path.extname(base)) {
      const withTs = `${base}.ts`
      if (existsSync(withTs)) base = withTs
    }
  }
  if (!base) return null
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  ]
  if (base.endsWith('.js')) candidates.push(`${base.slice(0, -3)}.ts`)
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) return candidate
    } catch {
      // keep trying
    }
  }
  return null
}

const production = walk(path.join(ROOT, 'apps'))
  .concat(walk(path.join(ROOT, 'packages')))
  .map((file) => ({ path: file, relative: path.relative(ROOT, file) }))
  .filter((file) => isProductionSource(file.relative))

const sourceFiles: SourceFile[] = production.map((file) => ({
  ...file,
  imports: importRefs(readFileSync(file.path, 'utf8')),
}))

function checkImports(): void {
  for (const file of sourceFiles) {
    const isWeb = file.relative.startsWith('apps/web/')
    const isPackage = file.relative.startsWith('packages/')
    for (const ref of file.imports) {
      if (!ref.runtime) continue
      const target = resolveLocal(file.path, ref.specifier)
      const targetRelative = target ? path.relative(ROOT, target) : null
      if (targetRelative) {
        if (
          isWeb &&
          (targetRelative.startsWith('apps/server/') ||
            targetRelative.startsWith('packages/database/'))
        ) {
          failures.push({
            check: 'frontend-server-import',
            message: `${file.relative} imports ${ref.specifier} (${targetRelative})`,
          })
        }
        if (isPackage && targetRelative.startsWith('apps/')) {
          failures.push({
            check: 'package-application-import',
            message: `${file.relative} imports application code ${ref.specifier}`,
          })
        }
        if (targetRelative.startsWith('tests/') || targetRelative.includes('/tests/')) {
          failures.push({
            check: 'production-test-import',
            message: `${file.relative} imports test helper ${ref.specifier}`,
          })
        }
      } else if (ref.specifier.startsWith('@monitoring/database') && isWeb) {
        failures.push({
          check: 'frontend-server-import',
          message: `${file.relative} imports ${ref.specifier}`,
        })
      }
    }
  }
}

function checkCycles(): void {
  const byPath = new Map(sourceFiles.map((file) => [file.path, file]))
  const edges = new Map<string, string[]>()
  for (const file of sourceFiles) {
    const targets = new Set<string>()
    for (const ref of file.imports) {
      if (!ref.runtime) continue
      const target = resolveLocal(file.path, ref.specifier)
      if (target && byPath.has(target)) targets.add(target)
    }
    edges.set(file.path, [...targets])
  }
  const colour = new Map<string, 'visiting' | 'done'>()
  const stack: string[] = []
  const reported = new Set<string>()
  function visit(file: string): void {
    const state = colour.get(file)
    if (state === 'done') return
    if (state === 'visiting') {
      const start = stack.indexOf(file)
      const cycle = [...stack.slice(start), file].map((item) => path.relative(ROOT, item))
      const key = [...cycle].sort().join('|')
      if (!reported.has(key)) {
        reported.add(key)
        failures.push({ check: 'import-cycle', message: cycle.join(' -> ') })
      }
      return
    }
    colour.set(file, 'visiting')
    stack.push(file)
    for (const next of edges.get(file) ?? []) visit(next)
    stack.pop()
    colour.set(file, 'done')
  }
  for (const file of sourceFiles) visit(file.path)
}

function packageFiles(directory: string, out: string[] = []): string[] {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (IGNORED.has(entry.name)) continue
    const absolute = path.join(directory, entry.name)
    if (entry.isDirectory()) packageFiles(absolute, out)
    else if (entry.name === 'package.json') out.push(absolute)
  }
  return out
}

function checkLegacyAgent(): void {
  for (const candidate of ['apps/agent-go', 'apps/agent-ts', 'apps/agent-legacy']) {
    if (existsSync(path.join(ROOT, candidate))) {
      notes.push(
        `${candidate} exists (expected: previous Go agent lives in the baseline worktree only)`,
      )
    }
  }
  const banned = new Set(['systeminformation', 'node-os-utils', 'ps-list'])
  for (const file of packageFiles(ROOT)) {
    const pkg = JSON.parse(readFileSync(file, 'utf8')) as {
      scripts?: Record<string, string>
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
      optionalDependencies?: Record<string, string>
    }
    const relative = path.relative(ROOT, file)
    for (const [name, script] of Object.entries(pkg.scripts ?? {})) {
      if (/agent-ts|agent-go|legacy.*agent/i.test(script)) {
        failures.push({
          check: 'legacy-agent',
          message: `${relative} script ${name} references ${script}`,
        })
      }
    }
    for (const section of [
      pkg.dependencies,
      pkg.devDependencies,
      pkg.optionalDependencies,
    ] as const) {
      for (const dependency of Object.keys(section ?? {})) {
        if (!banned.has(dependency)) continue
        failures.push({
          check: 'legacy-agent',
          message: `${relative} depends on removed TypeScript agent dependency ${dependency}`,
        })
      }
    }
  }
}

async function checkRoutes(): Promise<void> {
  const child = Bun.spawn([process.execPath, 'test', 'tests/route-inventory.test.ts'], {
    cwd: ROOT,
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...Bun.env, NODE_ENV: 'test', LOG_LEVEL: 'error' },
  })
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()])
  if (code !== 0) {
    failures.push({
      check: 'route-policy',
      message: stderr.trim().split('\n').slice(-8).join('\n') || 'route inventory test failed',
    })
  }
}

checkImports()
checkCycles()
checkLegacyAgent()
await checkRoutes()

if (notes.length) {
  process.stdout.write(`Architecture notes:\n${notes.map((note) => `  - ${note}`).join('\n')}\n`)
}
if (failures.length) {
  process.stderr.write(`Architecture check failed (${failures.length}):\n`)
  for (const failure of failures) process.stderr.write(`  [${failure.check}] ${failure.message}\n`)
  process.exit(1)
}
process.stdout.write(
  `Architecture checks passed: ${sourceFiles.length} production modules, no cycles or boundary violations.\n`,
)
