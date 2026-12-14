import { describe, expect, test } from 'bun:test'
import { LIVE_BUFFER_LIMIT, pushLivePoint } from '../apps/web/src/lib/live-buffer.ts'
import type { LivePoint } from '../apps/web/src/lib/live-point.ts'

function point(t: number, cpu = t): LivePoint {
  return { t, cpu, memory: 0, netRx: 0, netTx: 0 }
}

describe('live telemetry buffer', () => {
  test('appends points in order and bounds the buffer', () => {
    let buffer: LivePoint[] = []
    for (let index = 0; index < LIVE_BUFFER_LIMIT + 10; index += 1) {
      buffer = pushLivePoint(buffer, point(index))
    }
    expect(buffer).toHaveLength(LIVE_BUFFER_LIMIT)
    expect(buffer[0]?.t).toBe(10)
    expect(buffer.at(-1)?.t).toBe(LIVE_BUFFER_LIMIT + 9)
  })

  test('replaces a duplicate timestamp instead of growing the buffer', () => {
    const first = pushLivePoint([point(1, 10)], point(1, 25))
    expect(first).toHaveLength(1)
    expect(first[0]?.cpu).toBe(25)
  })

  test('ignores late points without mutating the existing buffer', () => {
    const buffer = [point(10), point(20)]
    expect(pushLivePoint(buffer, point(15))).toBe(buffer)
  })

  test('keeps machine buffers independent so late pages cannot cross-contaminate', () => {
    const a = pushLivePoint([], point(1))
    const b = pushLivePoint([], point(2))
    expect(a[0]?.t).toBe(1)
    expect(b[0]?.t).toBe(2)
    expect(pushLivePoint(b, point(3))[0]?.t).toBe(2)
  })

  test('supports explicit smaller limits for bounded consumers', () => {
    let buffer: LivePoint[] = []
    for (let index = 0; index < 5; index += 1) buffer = pushLivePoint(buffer, point(index), 3)
    expect(buffer.map((entry) => entry.t)).toEqual([2, 3, 4])
  })
})
