import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  EnrollmentResponseSchema,
  ServerToAgentMessageSchema,
} from '../packages/protocol/src/index.ts'

const fixtures = join(import.meta.dir, '..', 'packages', 'protocol', 'fixtures')

function jsonFiles(directory: string): string[] {
  return readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .sort()
}

describe('protocol fixtures', () => {
  test('every server WebSocket fixture matches the shared schema', () => {
    const directory = join(fixtures, 'server', 'ws')
    const files = jsonFiles(directory)
    expect(files.length).toBeGreaterThan(0)
    for (const name of files) {
      const payload = JSON.parse(readFileSync(join(directory, name), 'utf8'))
      const result = ServerToAgentMessageSchema.safeParse(payload)
      if (!result.success) {
        throw new Error(`server fixture ${name} is invalid: ${result.error.message}`)
      }
      expect(result.data.type).toBe(payload.type)
    }
  })

  test('the enrollment response fixture matches the shared schema', () => {
    const payload = JSON.parse(
      readFileSync(join(fixtures, 'server', 'http', 'enrollment_response.json'), 'utf8'),
    )
    const result = EnrollmentResponseSchema.safeParse(payload)
    if (!result.success) throw new Error(result.error.message)
    expect(result.data.status).toBe('online')
    expect(result.data.protocolVersion).toBe(1)
  })
})
