const SECRET_KEY_PATTERN =
  /(pass(word)?|secret|token|credential|authorization|api[-_]?key|private[-_]?key|ssh[-_]?key|passwordhash|hash)/i

export function redactValue(key: string, value: unknown): unknown {
  if (SECRET_KEY_PATTERN.test(key) && value !== undefined && value !== null) return '[REDACTED]'
  return redactObject(value)
}

export function redactObject(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[TRUNCATED]'
  if (Array.isArray(value)) return value.map((item) => redactObject(item, depth + 1))
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {}
    for (const [key, inner] of Object.entries(value)) {
      result[key] = SECRET_KEY_PATTERN.test(key) ? '[REDACTED]' : redactObject(inner, depth + 1)
    }
    return result
  }
  if (typeof value === 'string') {
    return value
      .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
      .replace(/((?:token|secret|password)=)[^&\s]+/gi, '$1[REDACTED]')
  }
  return value
}

export function redactText(text: string): string {
  return text
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
    .replace(/((?:token|secret|password|key)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
      '[REDACTED PRIVATE KEY]',
    )
}
