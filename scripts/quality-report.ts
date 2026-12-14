#!/usr/bin/env bun
/**
 * Source complexity report (Phase 6.5H).
 *
 * Non-blocking measurements to support maintainability review. Line counts are
 * not a code-quality score: cohesive domain modules may legitimately be large,
 * while a small file can still hide mixed responsibilities.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dir, '..')
const IGNORED = new Set(['node_modules', 'dist', 'build', '.git', 'coverage', '.demo'])
const EXCLUDED = [/migrations?\//, /\.d\.ts$/, /routeTree\.gen\.ts$/, /\.gen\.ts$/]
const JSON_OUTPUT = process.argv.includes('--json')

interface Measurement {
  path: string
  lines: number
  kind: 'production' | 'test' | 'tooling'
  area: string
}

function walk(directory: string, out: string[] = []): string[] {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (IGNORED.has(entry.name)) continue
    const absolute = path.join(directory, entry.name)
    if (entry.isDirectory()) walk(absolute, out)
    else if (/\.(ts|tsx|go)$/.test(entry.name)) out.push(absolute)
  }
  return out
}

function classify(relative: string): Measurement['kind'] {
  if (
    /\.(test|spec)\.(ts|tsx)$/.test(relative) ||
    /_test\.go$/.test(relative) ||
    relative.startsWith('tests/')
  ) {
    return 'test'
  }
  if (relative.startsWith('scripts/')) return 'tooling'
  return 'production'
}

function areaOf(relative: string): string {
  const parts = relative.split('/')
  if (relative.startsWith('apps/server')) return 'server'
  if (relative.startsWith('apps/web')) return 'web'
  if (relative.startsWith('apps/agent')) return 'agent'
  if (relative.startsWith('packages/')) return parts[1] ?? 'packages'
  if (relative.startsWith('scripts/')) return 'scripts'
  return 'tests'
}

const files = walk(path.join(ROOT, 'apps'))
  .concat(walk(path.join(ROOT, 'packages')))
  .concat(walk(path.join(ROOT, 'scripts')))
  .concat(walk(path.join(ROOT, 'tests')))
  .map((absolute) => path.relative(ROOT, absolute))
  .filter((relative) => !EXCLUDED.some((pattern) => pattern.test(relative)))
  .map((relative) => ({
    path: relative,
    lines: readFileSync(path.join(ROOT, relative), 'utf8').split('\n').length - 1,
    kind: classify(relative),
    area: areaOf(relative),
  }))

interface FunctionMeasurement {
  name: string
  path: string
  line: number
  lines: number
  react: boolean
}

function functionLines(source: string, startLine: number): number {
  const lines = source.split('\n')
  let depth = 0
  let started = false
  for (let index = startLine - 1; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    for (const character of line) {
      if (character === '{') {
        depth += 1
        started = true
      } else if (character === '}') depth -= 1
      if (started && depth <= 0) return index - startLine + 2
    }
  }
  return lines.length - startLine + 1
}

function findFunctions(file: Measurement): FunctionMeasurement[] {
  const source = readFileSync(path.join(ROOT, file.path), 'utf8')
  const lines = source.split('\n')
  const found: FunctionMeasurement[] = []
  const patterns: Array<{ regex: RegExp; react: (name: string) => boolean }> = [
    {
      regex: /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_]+)/,
      react: (n) => /^[A-Z]/.test(n),
    },
    {
      regex: /^\s*(?:export\s+)?(?:const|let)\s+([A-Za-z0-9_]+)\s*=\s*(?:async\s*)?\(/,
      react: (n) => /^[A-Z]/.test(n),
    },
    { regex: /^func\s+(?:\([^)]*\)\s*)?([A-Za-z0-9_]+)/, react: () => false },
  ]
  lines.forEach((line, index) => {
    for (const pattern of patterns) {
      const match = line.match(pattern.regex)
      if (!match?.[1]) continue
      const name = match[1]
      if (['if', 'for', 'while', 'switch', 'catch'].includes(name)) continue
      const length = functionLines(source, index + 1)
      found.push({
        name,
        path: file.path,
        line: index + 1,
        lines: length,
        react: file.path.endsWith('.tsx') && pattern.react(name),
      })
    }
  })
  return found
}

const production = files.filter((file) => file.kind === 'production')
const tests = files.filter((file) => file.kind === 'test')
const tooling = files.filter((file) => file.kind === 'tooling')
const functions = production.flatMap(findFunctions).sort((a, b) => b.lines - a.lines)

const importsPerModule = production
  .filter((file) => file.path.endsWith('.ts') || file.path.endsWith('.tsx'))
  .map((file) => {
    const source = readFileSync(path.join(ROOT, file.path), 'utf8')
    const count = [...source.matchAll(/^\s*(?:import|export)\b[\s\S]*?from\s+['"]/gm)].length
    return { path: file.path, imports: count }
  })
  .sort((a, b) => b.imports - a.imports)

const report = {
  generatedAt: new Date().toISOString(),
  summary: {
    productionFiles: production.length,
    testFiles: tests.length,
    toolingFiles: tooling.length,
    productionLines: production.reduce((sum, file) => sum + file.lines, 0),
    testLines: tests.reduce((sum, file) => sum + file.lines, 0),
    toolingLines: tooling.reduce((sum, file) => sum + file.lines, 0),
  },
  largestProductionFiles: production
    .filter((file) => file.path.endsWith('.ts') || file.path.endsWith('.tsx'))
    .sort((a, b) => b.lines - a.lines)
    .slice(0, 20),
  largestGoFiles: production
    .filter((file) => file.path.endsWith('.go'))
    .sort((a, b) => b.lines - a.lines)
    .slice(0, 10),
  largestTestFiles: tests.sort((a, b) => b.lines - a.lines).slice(0, 10),
  largestFunctions: functions.filter((fn) => !fn.react).slice(0, 25),
  largestReactComponents: functions.filter((fn) => fn.react).slice(0, 20),
  moduleImportCounts: importsPerModule.slice(0, 20),
  filesAbove700Lines: production.filter((file) => file.lines > 700),
}

if (JSON_OUTPUT) {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
} else {
  const line = (label: string, value: string | number) => `${label.padEnd(36)} ${value}`
  process.stdout.write('Source complexity report\n')
  process.stdout.write(`${'='.repeat(60)}\n`)
  process.stdout.write(`${line('Production files', report.summary.productionFiles)}\n`)
  process.stdout.write(`${line('Production lines', report.summary.productionLines)}\n`)
  process.stdout.write(`${line('Test files', report.summary.testFiles)}\n`)
  process.stdout.write(`${line('Test lines', report.summary.testLines)}\n`)
  process.stdout.write(`${line('Tooling files', report.summary.toolingFiles)}\n`)
  process.stdout.write(`${line('Tooling lines', report.summary.toolingLines)}\n\n`)
  process.stdout.write('Largest production files\n')
  for (const file of report.largestProductionFiles) {
    process.stdout.write(`  ${String(file.lines).padStart(5)}  ${file.path}\n`)
  }
  process.stdout.write('\nLargest named functions\n')
  for (const fn of report.largestFunctions) {
    process.stdout.write(`  ${String(fn.lines).padStart(5)}  ${fn.path}:${fn.line} ${fn.name}\n`)
  }
  process.stdout.write('\nLargest React components\n')
  for (const fn of report.largestReactComponents) {
    process.stdout.write(`  ${String(fn.lines).padStart(5)}  ${fn.path}:${fn.line} ${fn.name}\n`)
  }
  process.stdout.write('\nLargest Go files\n')
  for (const file of report.largestGoFiles) {
    process.stdout.write(`  ${String(file.lines).padStart(5)}  ${file.path}\n`)
  }
  if (report.filesAbove700Lines.length) {
    process.stdout.write('\nFiles above 700 lines (require explicit review)\n')
    for (const file of report.filesAbove700Lines) {
      process.stdout.write(`  ${String(file.lines).padStart(5)}  ${file.path}\n`)
    }
  }
  process.stdout.write(
    '\nLine counts support review; they are not a quality score. See docs/architecture.md for ownership.\n',
  )
}
