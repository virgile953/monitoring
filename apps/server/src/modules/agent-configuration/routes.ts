import type { MonitoringConfigPatch } from '@monitoring/protocol'
import type { Context, Hono } from 'hono'
import { z } from 'zod'
import { requireAdmin, requireFreshSession } from '../../auth/middleware.ts'
import type { AppEnv } from '../../auth/types.ts'
import { ApiError } from '../../http/errors.ts'
import { actorOf } from '../../http/identity.ts'
import type { AppDependencies } from '../../http/types.ts'
import { parseBody } from '../../http/validation.ts'
import type { ActorContext } from '../../services/agent-configuration/service.ts'

const patchSchema: z.ZodType<MonitoringConfigPatch> = z
  .object({
    intervals: z.record(z.string(), z.number()).optional(),
    enabledCollectors: z.array(z.string()).optional(),
    monitoredServices: z.array(z.string()).optional(),
    accountingInterfaces: z.array(z.string()).optional(),
  })
  .strict() as unknown as z.ZodType<MonitoringConfigPatch>

const resetFieldsSchema = z.array(z.string().min(1).max(80)).max(64)
const fingerprintSchema = z.string().regex(/^[a-f0-9]{64}$/)
const expectedVersionSchema = z.number().int().min(0)
const reasonSchema = z.string().max(500).optional()

const defaultsPatchSchema = z
  .object({
    settings: patchSchema.optional(),
    resetFields: resetFieldsSchema.optional(),
    expectedVersion: expectedVersionSchema,
    previewFingerprint: fingerprintSchema.optional(),
    reason: reasonSchema,
  })
  .strict()

const defaultsPreviewSchema = z
  .object({
    settings: patchSchema.optional(),
    resetFields: resetFieldsSchema.optional(),
  })
  .strict()

const profileCreateSchema = z
  .object({
    name: z.string().min(1).max(80),
    description: z.string().max(500).optional(),
    settings: patchSchema.optional(),
  })
  .strict()

const profileUpdateSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    description: z.string().max(1000).optional(),
    settings: patchSchema.optional(),
    resetFields: resetFieldsSchema.optional(),
    expectedVersion: expectedVersionSchema.optional(),
    previewFingerprint: fingerprintSchema.optional(),
    reason: reasonSchema,
  })
  .strict()

const profileDuplicateSchema = z
  .object({
    name: z.string().max(200).optional(),
    description: z.string().max(1000).optional(),
  })
  .strict()

const profilePreviewSchema = z
  .object({
    profileId: z.string().max(128).nullable().optional(),
    name: z.string().max(200).optional(),
    description: z.string().max(1000).optional(),
    settings: patchSchema.optional(),
    resetFields: resetFieldsSchema.optional(),
  })
  .strict()

const profileDeleteSchema = z
  .object({
    strategy: z.enum(['reassign', 'global', 'keep-as-overrides']).optional(),
    targetProfileId: z.string().max(128).nullable().optional(),
    expectedVersion: expectedVersionSchema.optional(),
  })
  .strict()

const machineProposalSchema = z
  .object({
    mode: z.enum(['local', 'managed']).optional(),
    profileId: z.string().max(128).nullable().optional(),
    overrides: patchSchema.optional(),
    resetOverrides: resetFieldsSchema.optional(),
    rollbackToRevision: z.number().int().min(1).optional(),
    expectedVersion: expectedVersionSchema.optional(),
    previewFingerprint: fingerprintSchema.optional(),
    reason: reasonSchema,
  })
  .strict()

const machineResetSchema = z
  .object({
    scope: z.enum(['overrides', 'inheritance', 'local']),
    expectedVersion: expectedVersionSchema.optional(),
    previewFingerprint: fingerprintSchema.optional(),
    reason: reasonSchema,
  })
  .strict()

const machineRetrySchema = z
  .object({
    expectedVersion: expectedVersionSchema.optional(),
    renewGeneration: z.boolean().optional(),
    reason: reasonSchema,
  })
  .strict()

const rollbackPreviewSchema = z.object({ revision: z.number().int().min(1) }).strict()

const rollbackSchema = z
  .object({
    revision: z.number().int().min(1),
    expectedVersion: expectedVersionSchema.optional(),
    previewFingerprint: fingerprintSchema.optional(),
    reason: reasonSchema,
  })
  .strict()

const bulkActionSchema = z
  .object({
    type: z.enum([
      'assign-profile',
      'remove-profile',
      'set-overrides',
      'reset-overrides',
      'set-mode',
      'retry',
      'enable-collector',
    ]),
    profileId: z.string().max(128).nullable().optional(),
    overrides: patchSchema.optional(),
    resetOverrides: resetFieldsSchema.optional(),
    mode: z.enum(['local', 'managed']).optional(),
    collector: z.string().min(1).max(64).optional(),
    reason: reasonSchema,
  })
  .strict()

const bulkPreviewSchema = z
  .object({
    machineIds: z.array(z.string().min(1).max(128)).min(1).max(200),
    action: bulkActionSchema,
    reason: reasonSchema,
  })
  .strict()

const bulkApplySchema = bulkPreviewSchema.extend({
  previewFingerprint: fingerprintSchema,
})

function actorOfRequest(c: Context<AppEnv>): ActorContext {
  return {
    id: actorOf(c),
    ip: c.get('clientIp'),
    type: 'user',
  }
}

async function optionalJson(c: { req: { text: () => Promise<string> } }): Promise<unknown> {
  const text = await c.req.text()
  if (!text.trim()) return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new ApiError(400, 'validation_error', 'Request body is not valid JSON')
  }
}

export function registerAgentConfigurationRoutes(app: Hono<AppEnv>, deps: AppDependencies): void {
  const { services } = deps
  const audit = (
    c: Context<AppEnv>,
    action: string,
    target: { type: string; id: string },
    details: Record<string, unknown>,
  ) => {
    services.audit.log(
      { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
      action,
      target,
      details,
    )
  }

  app.get('/api/v1/agent-configuration/collectors', (c) =>
    c.json(services.agentConfiguration.getCatalog()),
  )
  app.get('/api/v1/agent-configuration/catalog', (c) =>
    c.json(services.agentConfiguration.getCatalog()),
  )
  app.get('/api/v1/agent-configuration/overview', (c) =>
    c.json(services.agentConfiguration.getOverview()),
  )

  app.get('/api/v1/agent-configuration/defaults', (c) =>
    c.json(services.agentConfiguration.getDefaults()),
  )
  app.post('/api/v1/agent-configuration/defaults/preview', requireAdmin(), async (c) => {
    const body = parseBody(defaultsPreviewSchema, await c.req.json())
    return c.json(services.agentConfiguration.previewGlobal(body))
  })
  app.patch(
    '/api/v1/agent-configuration/defaults',
    requireAdmin(),
    requireFreshSession(),
    async (c) => {
      const body = parseBody(defaultsPatchSchema, await c.req.json())
      const result = services.agentConfiguration.updateGlobalDefaults(
        {
          settings: body.settings,
          resetFields: body.resetFields,
          expectedVersion: body.expectedVersion,
          previewFingerprint: body.previewFingerprint,
          reason: body.reason,
        },
        actorOfRequest(c),
      )
      audit(
        c,
        'agent_configuration.defaults.updated',
        { type: 'global', id: 'defaults' },
        {
          affectedCount: result.summary.changed,
          previousVersion: body.expectedVersion,
          newVersion: result.defaults.version,
          reason: body.reason ?? null,
          outcome: 'applied',
        },
      )
      return c.json(result)
    },
  )

  app.get('/api/v1/agent-configuration/profiles', (c) =>
    c.json({ profiles: services.agentConfiguration.listProfiles() }),
  )
  app.post('/api/v1/agent-configuration/profiles', requireAdmin(), async (c) => {
    const body = parseBody(profileCreateSchema, await c.req.json())
    const profile = services.agentConfiguration.createProfile(body, actorOfRequest(c))
    audit(
      c,
      'agent_configuration.profile.created',
      { type: 'profile', id: profile.id },
      {
        name: profile.name,
        version: profile.version,
      },
    )
    return c.json(profile, 201)
  })
  app.post('/api/v1/agent-configuration/profiles/preview', requireAdmin(), async (c) => {
    const body = parseBody(profilePreviewSchema, await c.req.json())
    return c.json(services.agentConfiguration.previewProfile(body.profileId ?? null, body))
  })
  app.get('/api/v1/agent-configuration/profiles/:id', (c) =>
    c.json(services.agentConfiguration.getProfile(c.req.param('id'))),
  )
  app.post('/api/v1/agent-configuration/profiles/:id/preview', requireAdmin(), async (c) => {
    const body = parseBody(profilePreviewSchema, await c.req.json())
    return c.json(services.agentConfiguration.previewProfile(c.req.param('id'), body))
  })
  app.patch('/api/v1/agent-configuration/profiles/:id', requireAdmin(), async (c) => {
    const body = parseBody(profileUpdateSchema, await c.req.json())
    const result = services.agentConfiguration.updateProfile(
      c.req.param('id'),
      body,
      actorOfRequest(c),
    )
    audit(
      c,
      'agent_configuration.profile.updated',
      { type: 'profile', id: result.profile.id },
      {
        previousVersion: body.expectedVersion ?? null,
        newVersion: result.profile.version,
        affectedCount: result.summary.changed,
        reason: body.reason ?? null,
        outcome: 'applied',
      },
    )
    return c.json(result)
  })
  app.post('/api/v1/agent-configuration/profiles/:id/duplicate', requireAdmin(), async (c) => {
    const body = parseBody(profileDuplicateSchema, await c.req.json())
    const profile = services.agentConfiguration.duplicateProfile(
      c.req.param('id'),
      body,
      actorOfRequest(c),
    )
    audit(
      c,
      'agent_configuration.profile.duplicated',
      { type: 'profile', id: profile.id },
      {
        sourceProfileId: c.req.param('id'),
        name: profile.name,
      },
    )
    return c.json(profile, 201)
  })
  app.get('/api/v1/agent-configuration/profiles/:id/deletion-impact', (c) =>
    c.json(services.agentConfiguration.deletionImpact(c.req.param('id'))),
  )
  app.delete(
    '/api/v1/agent-configuration/profiles/:id',
    requireAdmin(),
    requireFreshSession(),
    async (c) => {
      const body = parseBody(profileDeleteSchema, await optionalJson(c))
      const result = services.agentConfiguration.deleteProfile(
        c.req.param('id'),
        body,
        actorOfRequest(c),
      )
      audit(
        c,
        'agent_configuration.profile.deleted',
        { type: 'profile', id: c.req.param('id') },
        {
          strategy: result.strategy,
          affectedCount: result.summary.reassigned,
          changed: result.summary.changed,
          reason: null,
          outcome: 'deleted',
        },
      )
      return c.json(result)
    },
  )

  app.get('/api/v1/machines/:id/configuration', (c) =>
    c.json(services.agentConfiguration.getMachineConfiguration(c.req.param('id'))),
  )
  app.post('/api/v1/machines/:id/configuration/preview', requireAdmin(), async (c) => {
    const body = parseBody(machineProposalSchema, await c.req.json())
    return c.json(services.agentConfiguration.previewMachine(c.req.param('id'), body))
  })
  app.patch('/api/v1/machines/:id/configuration', requireAdmin(), async (c) => {
    const body = parseBody(machineProposalSchema, await c.req.json())
    const result = services.agentConfiguration.updateMachineConfiguration(
      c.req.param('id'),
      body,
      actorOfRequest(c),
    )
    audit(
      c,
      'agent_configuration.machine.updated',
      { type: 'machine', id: c.req.param('id') },
      {
        previousRevision:
          result.preview.currentStatus === 'local' ? 0 : result.preview.expectedVersion,
        newRevision: result.revision,
        previousVersion: body.expectedVersion ?? null,
        changed: result.changed,
        reason: body.reason ?? null,
        outcome: result.changed ? 'applied' : 'unchanged',
      },
    )
    return c.json(result)
  })
  app.post('/api/v1/machines/:id/configuration/reset', requireAdmin(), async (c) => {
    const body = parseBody(machineResetSchema, await c.req.json())
    const result = services.agentConfiguration.resetMachineConfiguration(
      c.req.param('id'),
      body,
      actorOfRequest(c),
    )
    audit(
      c,
      'agent_configuration.machine.reset',
      { type: 'machine', id: c.req.param('id') },
      {
        scope: body.scope,
        newRevision: result.revision,
        changed: result.changed,
        reason: body.reason ?? null,
      },
    )
    return c.json(result)
  })
  app.post('/api/v1/machines/:id/configuration/retry', requireAdmin(), async (c) => {
    const body = parseBody(machineRetrySchema, await optionalJson(c))
    const result = services.agentConfiguration.retryMachine(
      c.req.param('id'),
      body,
      actorOfRequest(c),
    )
    audit(
      c,
      'agent_configuration.machine.retried',
      { type: 'machine', id: c.req.param('id') },
      {
        renewGeneration: Boolean(body.renewGeneration),
        changed: result.changed,
        reason: body.reason ?? null,
      },
    )
    return c.json(result)
  })
  app.post('/api/v1/machines/:id/configuration/rollback/preview', requireAdmin(), async (c) => {
    const body = parseBody(rollbackPreviewSchema, await c.req.json())
    return c.json(services.agentConfiguration.previewRollback(c.req.param('id'), body.revision))
  })
  app.post(
    '/api/v1/machines/:id/configuration/rollback',
    requireAdmin(),
    requireFreshSession(),
    async (c) => {
      const body = parseBody(rollbackSchema, await c.req.json())
      const result = services.agentConfiguration.rollbackMachine(
        c.req.param('id'),
        body,
        actorOfRequest(c),
      )
      audit(
        c,
        'agent_configuration.machine.rollback',
        { type: 'machine', id: c.req.param('id') },
        {
          targetRevision: body.revision,
          newRevision: result.revision,
          previousVersion: body.expectedVersion ?? null,
          reason: body.reason ?? null,
          outcome: 'applied',
        },
      )
      return c.json(result)
    },
  )
  app.get('/api/v1/machines/:id/configuration/revisions', (c) => {
    const limitRaw = c.req.query('limit')
    const beforeRaw = c.req.query('before')
    const limit = limitRaw ? Number(limitRaw) : undefined
    const before = beforeRaw ? Number(beforeRaw) : undefined
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      throw new ApiError(400, 'validation_error', 'limit must be a positive integer')
    }
    if (before !== undefined && (!Number.isInteger(before) || before < 1)) {
      throw new ApiError(400, 'validation_error', 'before must be a positive integer')
    }
    return c.json(services.agentConfiguration.listRevisions(c.req.param('id'), { limit, before }))
  })
  app.get('/api/v1/machines/:id/configuration/revisions/:revision', (c) => {
    const revision = Number(c.req.param('revision'))
    if (!Number.isInteger(revision) || revision < 1) {
      throw new ApiError(400, 'validation_error', 'revision must be a positive integer')
    }
    return c.json(services.agentConfiguration.getRevision(c.req.param('id'), revision))
  })

  app.post('/api/v1/agent-configuration/bulk/preview', requireAdmin(), async (c) => {
    const body = parseBody(bulkPreviewSchema, await c.req.json())
    return c.json(services.agentConfiguration.previewBulk(body))
  })
  app.post(
    '/api/v1/agent-configuration/bulk/apply',
    requireAdmin(),
    requireFreshSession(),
    async (c) => {
      const body = parseBody(bulkApplySchema, await c.req.json())
      const result = services.agentConfiguration.applyBulk(body, actorOfRequest(c))
      audit(
        c,
        'agent_configuration.bulk.applied',
        { type: 'fleet', id: 'bulk' },
        {
          action: body.action.type,
          requestedCount: body.machineIds.length,
          changedCount: result.summary.changed,
          unchangedCount: result.summary.unchanged,
          errorCount: result.summary.errors,
          skippedCount: result.summary.skipped,
          reason: body.reason ?? null,
          outcome: result.summary.errors > 0 ? 'partial' : 'applied',
        },
      )
      return c.json(result)
    },
  )
}
