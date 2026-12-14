import { agentConfigurationMachines, agentConfigurationRevisions } from '@monitoring/database'
import type {
  AgentConfigurationRevisionDTO,
  AgentConfigurationRevisionsDTO,
} from '@monitoring/protocol'
import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm'
import { AgentConfigurationError } from './common.ts'
import { revisionDto } from './mappers.ts'
import type { AgentConfigurationService } from './service.ts'

export function listRevisions(
  ctx: AgentConfigurationService,
  machineId: string,
  input: { limit?: number; before?: number } = {},
): AgentConfigurationRevisionsDTO {
  ctx.requireMachine(machineId)
  const limit = Math.max(1, Math.min(input.limit ?? 25, 100))
  const conditions = [eq(agentConfigurationRevisions.machineId, machineId)]
  if (input.before !== undefined) {
    conditions.push(lt(agentConfigurationRevisions.revision, input.before))
  }
  const rows = ctx.db
    .select()
    .from(agentConfigurationRevisions)
    .where(and(...conditions))
    .orderBy(desc(agentConfigurationRevisions.revision))
    .limit(limit + 1)
    .all()
  const hasMore = rows.length > limit
  const items = rows.slice(0, limit).map(revisionDto)
  const totalRow = ctx.db
    .select({ count: sql<number>`count(*)` })
    .from(agentConfigurationRevisions)
    .where(eq(agentConfigurationRevisions.machineId, machineId))
    .get()
  return {
    items,
    limit,
    hasMore,
    nextBefore: hasMore ? (items[items.length - 1]?.revision ?? null) : null,
    total: Number(totalRow?.count ?? 0),
  }
}

export function getRevision(
  ctx: AgentConfigurationService,
  machineId: string,
  revision: number,
): AgentConfigurationRevisionDTO {
  ctx.requireMachine(machineId)
  const row = ctx.db
    .select()
    .from(agentConfigurationRevisions)
    .where(
      and(
        eq(agentConfigurationRevisions.machineId, machineId),
        eq(agentConfigurationRevisions.revision, revision),
      ),
    )
    .get()
  if (!row) {
    throw new AgentConfigurationError(404, 'revision_not_found', 'Configuration revision not found')
  }
  return revisionDto(row)
}

export function pruneRevisions(ctx: AgentConfigurationService, maxPerMachine = 200): number {
  let deleted = 0
  const machineIds = ctx.db
    .select({ machineId: agentConfigurationMachines.machineId })
    .from(agentConfigurationMachines)
    .all()
  for (const { machineId } of machineIds) {
    const state = ctx.rawState(machineId)
    if (!state) continue
    const protectedRevisions = new Set<number>()
    if (state.desiredRevision > 0) protectedRevisions.add(state.desiredRevision)
    if (state.appliedRevision !== null) protectedRevisions.add(state.appliedRevision)
    if (state.lastFailureRevision !== null) protectedRevisions.add(state.lastFailureRevision)
    const rows = ctx.db
      .select({ revision: agentConfigurationRevisions.revision })
      .from(agentConfigurationRevisions)
      .where(eq(agentConfigurationRevisions.machineId, machineId))
      .orderBy(desc(agentConfigurationRevisions.revision))
      .all()
    const keep = new Set<number>()
    let kept = 0
    for (const row of rows) {
      if (kept < maxPerMachine || protectedRevisions.has(row.revision)) {
        keep.add(row.revision)
        kept += 1
      }
    }
    const remove = rows.filter((row) => !keep.has(row.revision)).map((row) => row.revision)
    const DELETE_CHUNK = 500
    for (let offset = 0; offset < remove.length; offset += DELETE_CHUNK) {
      const chunk = remove.slice(offset, offset + DELETE_CHUNK)
      if (chunk.length === 0) continue
      ctx.db
        .delete(agentConfigurationRevisions)
        .where(
          and(
            eq(agentConfigurationRevisions.machineId, machineId),
            inArray(agentConfigurationRevisions.revision, chunk),
          ),
        )
        .run()
      deleted += chunk.length
    }
  }
  return deleted
}
