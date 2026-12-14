import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '@monitoring/database'
import { agentSessions } from '@monitoring/database'
import { and, eq, isNull } from 'drizzle-orm'

export type AnnouncedSession = {
  sessionId: string
  bootId: string
  agentVersion: string
  protocolVersion: number
  startedAt: number
  sequence: number
}

/** Persists agent session bookkeeping independently of websocket transport. */
export class AgentSessionStore {
  constructor(private readonly db: AppDatabase) {}

  /** Ends the session previously announced by a machine, if it is still open. */
  endReplaced(machineId: string, previousSessionId: string | null, now: number): void {
    this.db
      .update(agentSessions)
      .set({ endedAt: now, endReason: 'replaced' })
      .where(
        and(
          eq(agentSessions.machineId, machineId),
          isNull(agentSessions.endedAt),
          eq(agentSessions.sessionId, previousSessionId ?? ''),
        ),
      )
      .run()
  }

  announce(machineId: string, session: AnnouncedSession, now: number): void {
    this.db
      .insert(agentSessions)
      .values({
        id: randomUUID(),
        machineId,
        sessionId: session.sessionId,
        bootId: session.bootId,
        agentVersion: session.agentVersion,
        protocolVersion: session.protocolVersion,
        startedAt: session.startedAt,
        lastSeenAt: now,
        lastSequence: session.sequence,
      })
      .onConflictDoUpdate({
        target: agentSessions.sessionId,
        set: {
          lastSeenAt: now,
          bootId: session.bootId,
          agentVersion: session.agentVersion,
          protocolVersion: session.protocolVersion,
        },
      })
      .run()
  }

  touch(sessionId: string | null, sequence: number, now: number): void {
    if (!sessionId) return
    this.db
      .update(agentSessions)
      .set({ lastSeenAt: now, lastSequence: sequence })
      .where(eq(agentSessions.sessionId, sessionId))
      .run()
  }

  end(sessionId: string, reason: string, now: number): void {
    this.db
      .update(agentSessions)
      .set({ endedAt: now, endReason: reason })
      .where(and(eq(agentSessions.sessionId, sessionId), isNull(agentSessions.endedAt)))
      .run()
  }
}
