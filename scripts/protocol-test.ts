#!/usr/bin/env bun
/**
 * Cross-language protocol contract check.
 *
 * 1. The Go agent emits representative agent->server messages from its actual
 *    structs into a temporary directory.
 * 2. This script validates those bytes with the shared TypeScript schemas.
 * 3. The Go test consumes the checked-in server->agent fixtures through its
 *    real decoder, and this script also validates them with the shared schema.
 *
 * Running both directions in one command keeps the JSON wire format honest
 * without introducing a second hand-maintained protocol implementation.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  AgentMessageSchema,
  EnrollmentRequestSchema,
  EnrollmentResponseSchema,
  ServerToAgentMessageSchema,
} from '../packages/protocol/src/index.ts'

const root = resolve(import.meta.dir, '..')
const output = mkdtempSync(join(tmpdir(), 'monitoring-protocol-'))
const serverFixtures = join(root, 'packages', 'protocol', 'fixtures', 'server')
let failed = false

function fail(message: string): void {
  failed = true
  console.error(message)
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function validate(
  directory: string,
  schema: { safeParse: (value: unknown) => { success: boolean; error?: { message: string } } },
): void {
  for (const name of readdirSync(directory)
    .filter((file) => file.endsWith('.json'))
    .sort()) {
    const result = schema.safeParse(readJson(join(directory, name)))
    if (!result.success) fail(`${name}: ${result.error?.message ?? 'invalid'}`)
  }
}

try {
  const go = Bun.spawnSync(
    [
      'go',
      '-C',
      'apps/agent',
      'test',
      './internal/protocol',
      '-run',
      'TestProtocolFixtures',
      '-count=1',
      '-v',
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        CONTRACT_AGENT_OUT: output,
        CONTRACT_SERVER_DIR: join(serverFixtures, 'ws'),
      },
      stdout: 'pipe',
      stderr: 'inherit',
    },
  )
  if (go.exitCode !== 0) {
    console.error(go.stdout.toString())
    throw new Error(`go contract test exited with ${go.exitCode}`)
  }

  validate(join(output, 'ws'), AgentMessageSchema)
  validate(join(output, 'http'), EnrollmentRequestSchema)
  validate(join(serverFixtures, 'ws'), ServerToAgentMessageSchema)
  validate(join(serverFixtures, 'http'), {
    safeParse: (value) => EnrollmentResponseSchema.safeParse(value),
  })

  if (failed) {
    throw new Error('protocol fixtures did not match the shared schemas')
  }
  console.log('protocol contracts verified in both directions')
} finally {
  rmSync(output, { recursive: true, force: true })
}

if (failed) process.exit(1)
