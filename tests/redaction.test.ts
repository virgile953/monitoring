import { describe, expect, test } from 'bun:test'
import { redactObject, redactText, redactValue } from '../packages/shared/src/redact.ts'

const TOKEN = 'mch_fictionalcredentialmarker123456'
const ENROLL = 'enr_fictionalenrollmentmarker123456'
const PRIVATE_KEY =
  '-----BEGIN PRIVATE KEY-----\nfictional-private-key-material\n-----END PRIVATE KEY-----'

describe('centralized redaction', () => {
  test('redacts nested secret keys while preserving useful fields', () => {
    const input = {
      machineId: 'machine-1',
      hostname: 'node.example.test',
      password: 'fictional-password-marker',
      nested: {
        apiKey: 'fictional-api-key-marker',
        webhookSecret: 'fictional-webhook-marker',
        smtp: { username: 'alerts', passphrase: 'fictional-smtp-marker' },
        cookie: 'session=fictional-cookie-marker',
        twoFactor: { backupCodes: ['fictional-backup-code'] },
        totpURI: 'otpauth://totp/example?secret=fictional-totp',
        authorization: 'Bearer fictional-bearer-marker',
        safe: 'visible-diagnostic',
        count: 3,
      },
    }
    const result = redactObject(input) as typeof input
    expect(result.machineId).toBe('machine-1')
    expect(result.hostname).toBe('node.example.test')
    expect(result.password).toBe('[REDACTED]')
    expect(result.nested.apiKey).toBe('[REDACTED]')
    expect(result.nested.webhookSecret).toBe('[REDACTED]')
    expect(result.nested.smtp).toEqual({ username: 'alerts', passphrase: '[REDACTED]' })
    expect(result.nested.cookie).toBe('[REDACTED]')
    expect(result.nested.twoFactor).toEqual({ backupCodes: '[REDACTED]' })
    expect(result.nested.totpURI).toBe('[REDACTED]')
    expect(result.nested.authorization).toBe('[REDACTED]')
    expect(result.nested.safe).toBe('visible-diagnostic')
    expect(result.nested.count).toBe(3)
    expect(JSON.stringify(result)).not.toContain('fictional-')
    expect(JSON.stringify(result)).toContain('visible-diagnostic')
  })

  test('redacts credentials embedded in text and avoids over-redacting ordinary keys', () => {
    const text = [
      `Authorization: Bearer fictional-bearer-token`,
      `Basic Zm9vOmZvbw==`,
      `agent=${TOKEN}`,
      `enrollment=${ENROLL}`,
      `https://example.test/hook?token=fictional-query-token&monkey=visible&password=fictional-password`,
      PRIVATE_KEY,
    ].join('\n')
    const result = redactText(text)
    expect(result).not.toContain('fictional-bearer-token')
    expect(result).not.toContain('Zm9vOmZvbw')
    expect(result).not.toContain('fictionalcredentialmarker')
    expect(result).not.toContain('fictionalenrollmentmarker')
    expect(result).not.toContain('fictional-query-token')
    expect(result).not.toContain('fictional-password')
    expect(result).not.toContain('fictional-private-key-material')
    expect(result).toContain('monkey=visible')
    expect(result).toContain('[REDACTED PRIVATE KEY]')
  })

  test('serializes errors, dates, circular references and depth safely', () => {
    const cause = new Error(`upstream failed with ${TOKEN}`)
    const error = new Error(`request failed: Bearer fictional-error-token ${ENROLL}`, { cause })
    error.stack = `Error: fictional-stack-password=${'fictional-stack-value'}`
    const circular: Record<string, unknown> = { name: 'loop', error, at: new Date(0) }
    circular.self = circular
    const deep = { a: { b: { c: { d: { e: { f: { g: { value: 'too-deep' } } } } } } } }
    const result = redactObject(circular) as Record<string, unknown>
    const redactedError = result.error as {
      name: string
      message: string
      stack: string
      cause: { message: string }
    }
    expect(result.name).toBe('loop')
    expect(result.at).toBe('1970-01-01T00:00:00.000Z')
    expect(result.self).toBe('[CIRCULAR]')
    expect(redactedError.name).toBe('Error')
    expect(redactedError.message).not.toContain('fictional-error-token')
    expect(redactedError.message).not.toContain('fictionalenrollmentmarker')
    expect(redactedError.message).toContain('request failed')
    expect(redactedError.stack).not.toContain('fictional-stack-value')
    expect(redactedError.cause.message).not.toContain('fictionalcredentialmarker')
    expect(JSON.stringify(redactObject(deep))).toContain('[TRUNCATED]')
  })

  test('redactValue redacts sensitive keys and otherwise sanitizes the value', () => {
    expect(redactValue('machineToken', TOKEN)).toBe('[REDACTED]')
    expect(redactValue('message', `received ${ENROLL}`)).toBe('received enr_[REDACTED]')
    expect(redactValue('note', 'nothing sensitive')).toBe('nothing sensitive')
  })
})
