import type { UpdateSettingsPatch } from '@monitoring/protocol'
import type { Hono } from 'hono'
import { z } from 'zod'
import { requireAdmin, requireFreshSession } from '../../auth/middleware.ts'
import type { AppEnv } from '../../auth/types.ts'
import { ApiError } from '../../http/errors.ts'
import { actorOf } from '../../http/identity.ts'
import type { AppDependencies } from '../../http/types.ts'
import { parseBody } from '../../http/validation.ts'
import { coordinator } from '../../services/server-updates/client.ts'
import { request } from '../../services/server-updates/lifecycle.ts'
import { SoftwareUpdateError } from '../../services/software-updates/errors.ts'

const settingsPatchSchema = z
  .object({
    expectedVersion: z.number().int().min(1),
    enabled: z.boolean().optional(),
    offline: z.boolean().optional(),
    activeSource: z.enum(['local', 'http', 'official']).optional(),
    sourceUrl: z.string().max(2048).nullable().optional(),
    sourceName: z.string().max(120).optional(),
    serverChannel: z.enum(['stable', 'beta']).optional(),
    agentChannel: z.enum(['stable', 'beta']).optional(),
    automaticChecks: z.boolean().optional(),
    checkIntervalMinutes: z.number().int().min(5).max(10_080).optional(),
    automaticDownload: z.boolean().optional(),
    cacheRetention: z.number().int().min(1).max(20).optional(),
  })
  .strict()

const pinSchema = z.object({ pinned: z.boolean() }).strict()

const previewSchema = z
  .object({
    version: z.string().min(1).max(64),
    machineIds: z.array(z.string().min(1).max(128)).max(500).optional(),
  })
  .strict()

const applySchema = previewSchema.extend({
  canaryMachineId: z.string().min(1).max(128).nullable().optional(),
  stopOnFailure: z.boolean().default(true),
  previewFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  previewExpiresAt: z.number().int().min(0),
  name: z.string().trim().min(1).max(60).optional(),
})

function translate(error: unknown): never {
  if (error instanceof SoftwareUpdateError) {
    const status = error.status === 502 ? 503 : error.status
    throw new ApiError(status, error.code, error.message)
  }
  if (
    error &&
    typeof error === 'object' &&
    'status' in error &&
    'code' in error &&
    'message' in error
  ) {
    const typed = error as { status: number; code: string; message: string }
    throw new ApiError(typed.status as 400, typed.code, typed.message)
  }
  throw error
}

export function registerSoftwareUpdateRoutes(app: Hono<AppEnv>, deps: AppDependencies): void {
  const { services } = deps
  const updates = services.softwareUpdates
  app.get('/api/v1/software-updates/server', requireAdmin(), async (c) =>
    c.json(await coordinator(deps.config)),
  )
  app.post('/api/v1/software-updates/server', requireAdmin(), requireFreshSession(), async (c) => {
    try {
      const body = parseBody(request, await c.req.json())
      const actor = actorOf(c)
      const result = await coordinator(deps.config, { ...body, actor })
      services.audit.log(
        { type: 'user', id: actor },
        'software_updates.server.request',
        { type: 'server_update', id: body.id },
        { action: body.action, target: body.target, at: body.at },
      )
      return c.json(result, 202)
    } catch (error) {
      return translate(error)
    }
  })

  app.get('/api/v1/software-updates/overview', (c) => c.json(updates.overview()))

  app.get('/api/v1/software-updates/releases', (c) => c.json(updates.overview().releases))

  app.get('/api/v1/software-updates/settings', (c) => c.json(updates.settings.dto()))

  app.patch(
    '/api/v1/software-updates/settings',
    requireAdmin(),
    requireFreshSession(),
    async (c) => {
      const body = parseBody(settingsPatchSchema, await c.req.json()) as UpdateSettingsPatch
      try {
        return c.json(updates.updateSettings(body, actorOf(c)))
      } catch (error) {
        return translate(error)
      }
    },
  )

  app.post('/api/v1/software-updates/check', requireAdmin(), async (c) => {
    try {
      const result = await updates.checkNow({ manual: true, actor: actorOf(c) })
      return c.json({ result, overview: updates.overview() })
    } catch (error) {
      return translate(error)
    }
  })

  app.post(
    '/api/v1/software-updates/import-local',
    requireAdmin(),
    requireFreshSession(),
    async (c) => {
      try {
        return c.json(await updates.importLocal(actorOf(c)))
      } catch (error) {
        return translate(error)
      }
    },
  )

  app.post(
    '/api/v1/software-updates/artifacts/:id/download',
    requireAdmin(),
    requireFreshSession(),
    (c) => {
      try {
        return c.json(updates.queueDownload(c.req.param('id'), actorOf(c)), 202)
      } catch (error) {
        return translate(error)
      }
    },
  )

  app.post(
    '/api/v1/software-updates/artifacts/:id/cancel',
    requireAdmin(),
    requireFreshSession(),
    (c) => {
      try {
        return c.json(updates.cancelDownload(c.req.param('id'), actorOf(c)))
      } catch (error) {
        return translate(error)
      }
    },
  )

  app.post(
    '/api/v1/software-updates/artifacts/:id/retry',
    requireAdmin(),
    requireFreshSession(),
    async (c) => {
      try {
        return c.json(await updates.retryDownload(c.req.param('id'), actorOf(c)), 202)
      } catch (error) {
        return translate(error)
      }
    },
  )

  app.post('/api/v1/software-updates/artifacts/:id/verify', requireAdmin(), (c) => {
    try {
      return c.json(updates.verifyDownload(c.req.param('id'), actorOf(c)))
    } catch (error) {
      return translate(error)
    }
  })

  app.post(
    '/api/v1/software-updates/artifacts/:id/pin',
    requireAdmin(),
    requireFreshSession(),
    async (c) => {
      try {
        const body = parseBody(pinSchema, await c.req.json())
        return c.json(updates.pinArtifact(c.req.param('id'), body.pinned, actorOf(c)))
      } catch (error) {
        return translate(error)
      }
    },
  )

  app.delete(
    '/api/v1/software-updates/artifacts/:id',
    requireAdmin(),
    requireFreshSession(),
    (c) => {
      try {
        return c.json(updates.removeArtifact(c.req.param('id'), actorOf(c)))
      } catch (error) {
        return translate(error)
      }
    },
  )

  app.post(
    '/api/v1/software-updates/cache/enforce-retention',
    requireAdmin(),
    requireFreshSession(),
    (c) => {
      try {
        return c.json(updates.enforceRetention(actorOf(c)))
      } catch (error) {
        return translate(error)
      }
    },
  )

  app.post('/api/v1/software-updates/agent-updates/preview', requireAdmin(), async (c) => {
    try {
      const body = parseBody(previewSchema, await c.req.json())
      return c.json(updates.agentUpdatePreview(body))
    } catch (error) {
      return translate(error)
    }
  })

  app.post(
    '/api/v1/software-updates/agent-updates/apply',
    requireAdmin(),
    requireFreshSession(),
    async (c) => {
      try {
        const body = parseBody(applySchema, await c.req.json())
        const current = updates.agentUpdatePreview(
          {
            version: body.version,
            machineIds: body.machineIds,
          },
          body.previewExpiresAt,
        )
        if (body.previewExpiresAt < Date.now()) {
          throw new SoftwareUpdateError(
            'preview_expired',
            'The deployment preview expired. Refresh the preview and review the target machines again.',
            409,
          )
        }
        if (current.fingerprint !== body.previewFingerprint) {
          throw new SoftwareUpdateError(
            'stale_preview',
            'Machine eligibility or artifact availability changed after this preview was generated. Refresh the preview before starting the rollout.',
            409,
          )
        }
        if (!current.releaseInventoryId) {
          throw new SoftwareUpdateError(
            'release_not_ready',
            'Download and verify the agent artifact before starting a deployment rollout.',
            409,
          )
        }
        const releaseByMachine = new Map(
          current.targets
            .filter((t) => t.deploymentEligible && t.releaseId)
            .map((t) => [t.machineId, t.releaseId!]),
        )
        const rollout = await services.rollouts.create({
          name: body.name,
          releaseId: current.releaseInventoryId,
          releaseByMachine,
          machineIds: [...releaseByMachine.keys()],
          canaryMachineId: body.canaryMachineId ?? null,
          stopOnFailure: body.stopOnFailure,
          actor: actorOf(c),
        })
        services.audit.log(
          { type: 'user', id: actorOf(c), ip: c.get('clientIp') },
          'software_updates.agent_updates.apply',
          { type: 'rollout', id: rollout.id },
          { version: body.version, machines: body.machineIds?.length ?? current.targets.length },
        )
        return c.json({ rollout, preview: current }, 201)
      } catch (error) {
        return translate(error)
      }
    },
  )
}
