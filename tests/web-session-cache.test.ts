import { describe, expect, test } from 'bun:test'
import { clearUserScopedQueries } from '../apps/web/src/lib/session.ts'

describe('frontend session cache hygiene', () => {
  test('clears application queries while keeping the session entry', () => {
    const store = new Map<string, unknown>([
      ['session', { user: { id: 'user-a' } }],
      ['machines', [{ id: 'machine-a' }]],
      ['machine', { name: 'private host name' }],
    ])
    const client = {
      removeQueries(options: { predicate?: (query: { queryKey: readonly unknown[] }) => boolean }) {
        if (!options.predicate) {
          store.clear()
          return
        }
        for (const key of [...store.keys()]) {
          if (options.predicate({ queryKey: [key] })) store.delete(key)
        }
      },
    }
    clearUserScopedQueries(client)
    expect(store.has('machines')).toBe(false)
    expect(store.has('machine')).toBe(false)
    expect(store.get('session')).toEqual({ user: { id: 'user-a' } })
  })
})

test('resets live state safely without a mounted provider', async () => {
  const { resetLiveState } = await import('../apps/web/src/hooks/use-live.tsx')
  expect(() => resetLiveState()).not.toThrow()
})
