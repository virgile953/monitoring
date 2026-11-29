/** Drizzle's Bun SQLite `.run()` is typed as void but returns change metadata at runtime. */
export function changesOf(result: unknown): number {
  const changes = (result as { changes?: number } | null)?.changes
  return typeof changes === 'number' ? changes : 0
}
