const SECRET_KEY_PATTERN =
  /(pass(word|phrase)?|secret|token|credential|authorization|cookie|pepper|api[-_]?key|access[-_]?key|private[-_]?key|ssh[-_]?key|signing[-_]?key|encryption[-_]?key|client[-_]?secret|passwordhash|hash|backup[-_]?codes?|totp(uri)?|otpauth)/i

const MAX_DEPTH = 6

export function redactValue(key: string, value: unknown): unknown {
  if (SECRET_KEY_PATTERN.test(key) && value !== undefined && value !== null) return '[REDACTED]'
  return redactObject(value)
}

export function redactObject(value: unknown, depth = 0, seen?: WeakSet<object>): unknown {
  if (depth > MAX_DEPTH) return '[TRUNCATED]'
  if (typeof value === 'string') return redactText(value)
  if (value === null || value === undefined || typeof value !== 'object') return value
  if (value instanceof Date) return value.toISOString()
  if (value instanceof Error) {
    const result: Record<string, unknown> = {
      name: value.name,
      message: redactText(value.message),
    }
    if (value.stack) result.stack = redactText(value.stack)
    const cause = (value as Error & { cause?: unknown }).cause
    if (cause !== undefined) result.cause = redactObject(cause, depth + 1, seen)
    return result
  }
  const visited = seen ?? new WeakSet<object>()
  if (visited.has(value)) return '[CIRCULAR]'
  visited.add(value)
  if (Array.isArray(value)) {
    return value.map((item) => redactObject(item, depth + 1, visited))
  }
  const result: Record<string, unknown> = {}
  for (const [key, inner] of Object.entries(value)) {
    result[key] = SECRET_KEY_PATTERN.test(key)
      ? inner === undefined || inner === null
        ? inner
        : '[REDACTED]'
      : redactObject(inner, depth + 1, visited)
  }
  return result
}

export function redactText(text: string): string {
  return text
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      '[REDACTED PRIVATE KEY]',
    )
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]')
    .replace(/\b(Basic)\s+[A-Za-z0-9+/=]+/gi, '$1 [REDACTED]')
    .replace(/\b(mch_)[A-Za-z0-9_-]{4,}/g, '$1[REDACTED]')
    .replace(/\b(enr_)[A-Za-z0-9_-]{4,}/g, '$1[REDACTED]')
    .replace(
      /([?&;\s:"'(),{}[\]-]|^)((?:access[_-]?|api[_-]?|private[_-]?|signing[_-]?|ssh[_-]?|encryption[_-]?)?key|token|secret|password|passphrase|authorization|code|signature)=([^&\s"']+)/gi,
      '$1$2=[REDACTED]',
    )
}
