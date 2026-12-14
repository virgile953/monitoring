// ---------------------------------------------------------------------------
// Port expressions
// ---------------------------------------------------------------------------

export const SPEEDTEST_MAX_EXPANDED_PORTS_DEFAULT = 128
const PORT_EXPRESSION_MAX_LENGTH = 2048

export interface ParsedPortExpression {
  original: string
  valid: boolean
  /** Ports in first-seen order, deduplicated. */
  ports: number[]
  /** Compact, sorted display form such as "5200-5209,5215". */
  normalized: string
  count: number
  error: string | null
}

/**
 * Parses an iperf3 port expression shared by the backend, the web UI and the
 * Go agent: single ports, comma lists, inclusive ranges and whitespace.
 * Overlaps are deduplicated and the original ordering is preserved.
 */
export function parsePortExpression(
  expression: string,
  maxPorts: number = SPEEDTEST_MAX_EXPANDED_PORTS_DEFAULT,
): ParsedPortExpression {
  const original = typeof expression === 'string' ? expression : ''
  const trimmed = original.trim()
  const invalid = (error: string): ParsedPortExpression => ({
    original,
    valid: false,
    ports: [],
    normalized: '',
    count: 0,
    error,
  })
  if (!trimmed) return invalid('A port expression is required')
  if (trimmed.length > PORT_EXPRESSION_MAX_LENGTH) return invalid('Port expression is too long')
  if (!Number.isInteger(maxPorts) || maxPorts < 1) return invalid('Invalid maximum port count')

  const seen = new Set<number>()
  const ports: number[] = []
  const segments = trimmed.split(',')
  for (const rawSegment of segments) {
    const segment = rawSegment.trim()
    if (!segment) return invalid('Port expression contains an empty entry')
    const match = /^(\d{1,5})(?:\s*-\s*(\d{1,5}))?$/.exec(segment)
    if (!match) return invalid(`Invalid port expression segment "${segment}"`)
    const start = Number(match[1])
    const end = match[2] === undefined ? start : Number(match[2])
    if (!Number.isInteger(start) || !Number.isInteger(end)) {
      return invalid(`Invalid port expression segment "${segment}"`)
    }
    if (start < 1 || start > 65535 || end < 1 || end > 65535) {
      return invalid('Ports must be between 1 and 65535')
    }
    if (end < start) return invalid(`Reversed port range "${segment}"`)
    if (end - start + 1 > maxPorts) {
      return invalid(`Port expression expands to more than ${maxPorts} ports`)
    }
    for (let port = start; port <= end; port += 1) {
      if (seen.has(port)) continue
      seen.add(port)
      ports.push(port)
      if (ports.length > maxPorts) {
        return invalid(`Port expression expands to more than ${maxPorts} ports`)
      }
    }
  }
  if (!ports.length) return invalid('Port expression expands to no ports')
  return {
    original,
    valid: true,
    ports,
    normalized: normalizePortList(ports),
    count: ports.length,
    error: null,
  }
}

export function normalizePortList(ports: readonly number[]): string {
  const sorted = [...new Set(ports)].sort((left, right) => left - right)
  const ranges: string[] = []
  let index = 0
  while (index < sorted.length) {
    const start = sorted[index] as number
    let end = start
    while (index + 1 < sorted.length && (sorted[index + 1] as number) === end + 1) {
      index += 1
      end = sorted[index] as number
    }
    ranges.push(start === end ? String(start) : `${start}-${end}`)
    index += 1
  }
  return ranges.join(',')
}

