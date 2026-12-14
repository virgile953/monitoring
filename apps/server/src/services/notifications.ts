import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '@monitoring/database'
import {
  incidents,
  notificationDestinations,
  notificationJobs,
  notificationLogs,
} from '@monitoring/database'
import type { IncidentDTO, NotificationDestinationDTO } from '@monitoring/protocol'
import { decryptJson, encryptJson } from '@monitoring/shared/crypto.ts'
import { redactText } from '@monitoring/shared/redact.ts'
import { and, asc, eq, lte } from 'drizzle-orm'
import type { AppConfig } from '../config.ts'
import type { Logger } from '../logger.ts'
import { assertExternalExecutionAllowed, externalExecutionAllowed } from './execution.ts'

type DestinationConfig = Record<string, unknown>

const MAX_ATTEMPTS = 5
const BACKOFF_MS = [30_000, 120_000, 600_000, 3_600_000, 3_600_000]

export class NotificationService {
  private timer: ReturnType<typeof setInterval> | null = null
  private running = false

  constructor(
    private readonly db: AppDatabase,
    private readonly config: AppConfig,
    private readonly logger: Logger,
  ) {}

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.processQueue(), 5_000)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  list(): NotificationDestinationDTO[] {
    return this.db
      .select()
      .from(notificationDestinations)
      .orderBy(notificationDestinations.name)
      .all()
      .map((row) => this.dto(row))
  }

  get(id: string): NotificationDestinationDTO | null {
    const row = this.db
      .select()
      .from(notificationDestinations)
      .where(eq(notificationDestinations.id, id))
      .get()
    return row ? this.dto(row) : null
  }

  create(input: { name: string; type: string; enabled: boolean; config: DestinationConfig }) {
    const now = Date.now()
    const row = this.db
      .insert(notificationDestinations)
      .values({
        id: randomUUID(),
        name: input.name,
        type: input.type,
        enabled: input.enabled,
        configEncrypted: encryptJson(input.config, this.config.encryptionKey),
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get()
    return this.dto(row)
  }

  update(
    id: string,
    input: { name?: string; enabled?: boolean; config?: DestinationConfig },
  ): NotificationDestinationDTO | null {
    const existing = this.db
      .select()
      .from(notificationDestinations)
      .where(eq(notificationDestinations.id, id))
      .get()
    if (!existing) return null
    const current =
      decryptJson<DestinationConfig>(existing.configEncrypted, this.config.encryptionKey) ?? {}
    const nextConfig = input.config ? mergeConfig(current, input.config) : current
    this.db
      .update(notificationDestinations)
      .set({
        name: input.name ?? existing.name,
        enabled: input.enabled ?? existing.enabled,
        configEncrypted: encryptJson(nextConfig, this.config.encryptionKey),
        updatedAt: Date.now(),
      })
      .where(eq(notificationDestinations.id, id))
      .run()
    return this.get(id)
  }

  remove(id: string): void {
    this.db.delete(notificationDestinations).where(eq(notificationDestinations.id, id)).run()
  }

  enqueueForIncident(
    incidentId: string,
    event: 'opened' | 'resolved' | 'acknowledged' | 'escalated',
    destinationIds: string[],
  ): number {
    const incident = this.db.select().from(incidents).where(eq(incidents.id, incidentId)).get()
    if (!incident) return 0
    let ids = destinationIds
    if (!ids.length) {
      ids = this.db
        .select({ id: notificationDestinations.id })
        .from(notificationDestinations)
        .where(eq(notificationDestinations.enabled, true))
        .all()
        .map((row) => row.id)
    }
    if (!ids.length) return 0
    const payload = {
      event,
      incident: {
        id: incident.id,
        title: incident.title,
        message: incident.message,
        severity: incident.severity,
        kind: incident.kind,
        status: incident.status,
        machineId: incident.machineId,
        startedAt: incident.startedAt,
      },
    }
    const now = Date.now()
    this.db.transaction((tx) => {
      for (const destinationId of ids) {
        tx.insert(notificationJobs)
          .values({
            id: randomUUID(),
            incidentId,
            destinationId,
            event,
            payload,
            status: 'pending',
            attempts: 0,
            nextAttemptAt: now,
            createdAt: now,
          })
          .run()
      }
    })
    return ids.length
  }

  async test(id: string): Promise<{ ok: boolean; error?: string }> {
    if (!externalExecutionAllowed(this.config)) {
      return { ok: false, error: 'Notifications are disabled in demonstration mode' }
    }
    const row = this.db
      .select()
      .from(notificationDestinations)
      .where(eq(notificationDestinations.id, id))
      .get()
    if (!row) return { ok: false, error: 'Destination not found' }
    const destination = this.dto(row)
    const config =
      decryptJson<DestinationConfig>(row.configEncrypted, this.config.encryptionKey) ?? {}
    try {
      await this.deliver(destination.type, config, {
        event: 'test',
        incident: {
          id: 'test',
          title: 'Test notification',
          message: 'This is a test notification from Infrastructure Monitoring.',
          severity: 'info',
          kind: 'test',
          status: 'open',
          startedAt: Date.now(),
        },
      })
      this.log(id, null, true, 'test notification sent')
      return { ok: true }
    } catch (error) {
      const message = redactText(error instanceof Error ? error.message : String(error))
      this.log(id, null, false, message)
      return { ok: false, error: message }
    }
  }

  async processQueue(now = Date.now()): Promise<void> {
    if (!externalExecutionAllowed(this.config)) return
    if (this.running) return
    this.running = true
    try {
      const jobs = this.db
        .select()
        .from(notificationJobs)
        .where(
          and(eq(notificationJobs.status, 'pending'), lte(notificationJobs.nextAttemptAt, now)),
        )
        .orderBy(asc(notificationJobs.nextAttemptAt))
        .limit(20)
        .all()
      for (const job of jobs) {
        const destination = this.db
          .select()
          .from(notificationDestinations)
          .where(eq(notificationDestinations.id, job.destinationId))
          .get()
        if (!destination?.enabled) {
          this.db
            .update(notificationJobs)
            .set({ status: 'skipped', lastError: 'Destination disabled or removed' })
            .where(eq(notificationJobs.id, job.id))
            .run()
          continue
        }
        const config = decryptJson<DestinationConfig>(
          destination.configEncrypted,
          this.config.encryptionKey,
        )
        if (!config) {
          this.db
            .update(notificationJobs)
            .set({
              status: 'failed',
              lastError: 'Destination configuration could not be decrypted',
            })
            .where(eq(notificationJobs.id, job.id))
            .run()
          continue
        }
        const attempts = job.attempts + 1
        try {
          await this.deliver(destination.type, config, job.payload)
          this.db
            .update(notificationJobs)
            .set({ status: 'sent', attempts, sentAt: Date.now() })
            .where(eq(notificationJobs.id, job.id))
            .run()
          this.log(destination.id, job.id, true, null)
        } catch (error) {
          const message = redactText(error instanceof Error ? error.message : String(error))
          const backoff = BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)] ?? 3_600_000
          this.db
            .update(notificationJobs)
            .set({
              status: attempts >= MAX_ATTEMPTS ? 'failed' : 'pending',
              attempts,
              nextAttemptAt: now + backoff + Math.floor(Math.random() * 10_000),
              lastError: message,
            })
            .where(eq(notificationJobs.id, job.id))
            .run()
          this.log(destination.id, job.id, false, message)
          this.logger.warn('notification.delivery.failed', {
            jobId: job.id,
            destinationId: destination.id,
            attempts,
            error: message,
          })
        }
      }
    } finally {
      this.running = false
    }
  }

  recoverInterrupted(): void {
    this.db
      .update(notificationJobs)
      .set({ status: 'pending', nextAttemptAt: Date.now() })
      .where(eq(notificationJobs.status, 'sending'))
      .run()
  }

  private async deliver(
    type: string,
    config: DestinationConfig,
    payload: Record<string, unknown>,
  ): Promise<void> {
    assertExternalExecutionAllowed(this.config, 'notification-delivery')
    if (type === 'webhook') {
      const url = String(config.url ?? '')
      validateWebhookUrl(url)
      const response = await fetchWithTimeout(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(config.headers as Record<string, string> | undefined),
        },
        body: JSON.stringify(payload),
      })
      if (!response.ok) throw new Error(`Webhook responded ${response.status}`)
      return
    }
    if (type === 'discord') {
      const url = String(config.webhookUrl ?? '')
      validateWebhookUrl(url)
      const incident = payload.incident as Record<string, unknown> | undefined
      const response = await fetchWithTimeout(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          content: incident
            ? `[${String(incident.severity).toUpperCase()}] ${incident.title}\n${incident.message}`
            : JSON.stringify(payload),
        }),
      })
      if (!response.ok) throw new Error(`Discord responded ${response.status}`)
      return
    }
    if (type === 'telegram') {
      const token = String(config.botToken ?? '')
      const chatId = String(config.chatId ?? '')
      if (!token || !chatId) throw new Error('Telegram bot token and chat id are required')
      const incident = payload.incident as Record<string, unknown> | undefined
      const text = incident
        ? `[${String(incident.severity).toUpperCase()}] ${incident.title}\n${incident.message}`
        : JSON.stringify(payload)
      const response = await fetchWithTimeout(
        `https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
        },
      )
      if (!response.ok) throw new Error(`Telegram responded ${response.status}`)
      return
    }
    if (type === 'smtp') {
      const nodemailer = await import('nodemailer')
      const transport = nodemailer.createTransport({
        host: String(config.host ?? ''),
        port: Number(config.port ?? 587),
        secure: Boolean(config.secure ?? false),
        auth:
          config.username && config.password
            ? { user: String(config.username), pass: String(config.password) }
            : undefined,
        connectionTimeout: 10_000,
      })
      const incident = payload.incident as Record<string, unknown> | undefined
      await transport.sendMail({
        from: String(config.from ?? config.username ?? 'monitoring@localhost'),
        to: String(config.to ?? ''),
        subject: incident ? `[${incident.severity}] ${incident.title}` : 'Test notification',
        text: incident ? String(incident.message) : JSON.stringify(payload, null, 2),
      })
      return
    }
    throw new Error(`Unsupported notification type: ${type}`)
  }

  private log(
    destinationId: string,
    jobId: string | null,
    success: boolean,
    message: string | null,
  ): void {
    this.db.insert(notificationLogs).values({ destinationId, jobId, success, message }).run()
  }

  private dto(row: typeof notificationDestinations.$inferSelect): NotificationDestinationDTO {
    const config =
      decryptJson<DestinationConfig>(row.configEncrypted, this.config.encryptionKey) ?? {}
    return {
      id: row.id,
      name: row.name,
      type: row.type as NotificationDestinationDTO['type'],
      enabled: row.enabled,
      config: redactDestinationConfig(config),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }
  }
}

export function redactDestinationConfig(config: DestinationConfig): DestinationConfig {
  const result: DestinationConfig = {}
  for (const [key, value] of Object.entries(config)) {
    if (typeof value === 'string' && /token|secret|password|url|key/i.test(key)) {
      result[key] = value ? '••••••••' : ''
    } else if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      result[key] = value
    } else {
      result[key] = '••••••••'
    }
  }
  return result
}

function mergeConfig(current: DestinationConfig, incoming: DestinationConfig): DestinationConfig {
  const next: DestinationConfig = { ...current }
  for (const [key, value] of Object.entries(incoming)) {
    if (typeof value === 'string' && value === '••••••••') continue
    if (typeof value === 'string' && value.trim() === '' && current[key]) continue
    next[key] = value
  }
  return next
}

function validateWebhookUrl(raw: string): void {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('Invalid webhook URL')
  }
  if (!['https:', 'http:'].includes(url.protocol))
    throw new Error('Webhook URL must use HTTP or HTTPS')
  if (url.hostname === '169.254.169.254' || url.hostname === 'metadata.google.internal') {
    throw new Error('Webhook target is not permitted')
  }
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10_000)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timeout)
  }
}

export type { IncidentDTO }
