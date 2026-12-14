import type { ProcessSample } from '@monitoring/protocol'

/**
 * The live process table is needed every few seconds, but rewriting a large
 * JSON list on every report would create avoidable SQLite write amplification.
 * Reports update an in-memory snapshot; the durable snapshot is throttled and
 * the existing row remains the restart fallback.
 */
export const PROCESS_STATE_PERSIST_MS = 15_000
export const PROCESS_HISTORY_INTERVAL_MS = 60_000

export interface CurrentProcessState {
  observedAt: number
  lastHistoryAt: number | null
}

export interface ProcessPersistenceDecision {
  stale: boolean
  persistHistory: boolean
  persistState: boolean
  lastHistoryAt: number | null
}

export function decideProcessPersistence(
  existing: CurrentProcessState | null | undefined,
  cachedObservedAt: number | null,
  observedAt: number,
): ProcessPersistenceDecision {
  if (
    (existing && observedAt <= existing.observedAt) ||
    (cachedObservedAt !== null && observedAt <= cachedObservedAt)
  ) {
    return {
      stale: true,
      persistHistory: false,
      persistState: false,
      lastHistoryAt: existing?.lastHistoryAt ?? null,
    }
  }
  const persistHistory =
    !existing?.lastHistoryAt || observedAt - existing.lastHistoryAt >= PROCESS_HISTORY_INTERVAL_MS
  const persistState =
    !existing || persistHistory || observedAt - existing.observedAt >= PROCESS_STATE_PERSIST_MS
  return {
    stale: false,
    persistHistory,
    persistState,
    lastHistoryAt: persistHistory ? observedAt : (existing?.lastHistoryAt ?? null),
  }
}

/**
 * Persist a bounded union of the busiest and largest processes once per minute.
 * The live list keeps up to 160 rows, but history must stay predictable.
 */
export function selectProcessHistory(processes: ProcessSample[]): ProcessSample[] {
  const selected = new Map<string, ProcessSample>()
  const rank = (items: ProcessSample[], value: (item: ProcessSample) => number) => {
    for (const process of items
      .slice()
      .sort((a, b) => value(b) - value(a))
      .slice(0, 24)) {
      selected.set(`${process.pid}:${process.startedAt}`, process)
    }
  }
  rank(processes, (process) => process.cpuPct ?? -1)
  rank(processes, (process) => process.memoryBytes)
  return [...selected.values()].slice(0, 48)
}
