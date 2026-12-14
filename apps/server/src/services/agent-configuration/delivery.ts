import { isDeepStrictEqual } from 'node:util'
import type { AppDatabase } from '@monitoring/database'
import { agentConfigurationMachines, agentConfigurationRevisions } from '@monitoring/database'
import {
  type ActiveMonitoringConfig,
  type AgentConfigurationDeliveryStatus,
  type ConfigAppliedMessage,
  ConfigLimitationSchema,
  MONITORING_CONFIG_CAPABILITY,
  MONITORING_CONFIG_SCHEMA_VERSION,
  type MonitoringConfig,
  type MonitoringConfigSnapshot,
  normalizeMonitoringConfig,
  validateMonitoringConfig,
} from '@monitoring/protocol'
import { eq } from 'drizzle-orm'
import type { AppConfig } from '../../config.ts'
import type { EventBus } from '../../events.ts'
import type { Logger } from '../../logger.ts'
import { assertExternalExecutionAllowed } from '../execution.ts'
import type { MachineService } from '../machines.ts'
import { localSnapshotDigest } from './resolver.ts'

export const DELIVERY_ACK_TIMEOUT_MS = 10_000
export const DELIVERY_MAX_ATTEMPTS = 5
export const DELIVERY_MAX_BACKOFF_MS = 60_000

export type AgentConfigurationPublisher = (
  machineId: string,
  snapshot: MonitoringConfigSnapshot,
) => boolean

type MachineStateRow = typeof agentConfigurationMachines.$inferSelect
type DeliveryChange =
  | 'desired'
  | 'delivered'
  | 'applied'
  | 'limited'
  | 'rejected'
  | 'reverted'
  | 'capability'
  | 'local'
  | 'retrying'
  | 'out-of-sync'

export interface AckResult {
  accepted: boolean
  reason?: string
  duplicate?: boolean
}

export class AgentConfigurationDelivery {
  private publisher: AgentConfigurationPublisher | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private started = false

  constructor(
    private readonly db: AppDatabase,
    private readonly config: AppConfig,
    private readonly machines: MachineService,
    private readonly bus: EventBus,
    private readonly logger: Logger,
  ) {}

  setPublisher(publisher: AgentConfigurationPublisher | null): void {
    this.publisher = publisher
  }

  start(now = Date.now()): void {
    if (this.started) return
    this.started = true
    this.recoverPending(now)
    this.timer = setInterval(() => {
      try {
        this.tick()
      } catch (error) {
        this.logger.warn('agent.configuration.tick_failed', {
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }, 2_000)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.started = false
  }

  private emit(
    machineId: string,
    change: DeliveryChange,
    row: Pick<MachineStateRow, 'deliveryStatus' | 'desiredRevision'>,
  ): void {
    this.bus.emit('agent.configuration.changed', {
      machineId,
      change,
      status: row.deliveryStatus,
      revision: row.desiredRevision,
    })
  }

  private updateRow(
    machineId: string,
    values: Partial<typeof agentConfigurationMachines.$inferInsert>,
    now: number,
    change?: DeliveryChange,
  ): MachineStateRow | undefined {
    const existing = this.getRow(machineId)
    if (!existing) return undefined
    const changed = Object.entries(values).some(
      ([key, value]) => !isDeepStrictEqual(existing[key as keyof MachineStateRow], value),
    )
    if (!changed) return existing
    this.db
      .update(agentConfigurationMachines)
      .set({ ...values, updatedAt: now })
      .where(eq(agentConfigurationMachines.machineId, machineId))
      .run()
    const next = this.getRow(machineId)
    if (next && change) this.emit(machineId, change, next)
    return next
  }

  getRow(machineId: string): MachineStateRow | undefined {
    return this.db
      .select()
      .from(agentConfigurationMachines)
      .where(eq(agentConfigurationMachines.machineId, machineId))
      .get()
  }

  private snapshotForRow(row: MachineStateRow): MonitoringConfigSnapshot | null {
    if (row.desiredRevision < 1) return null
    if (row.mode === 'local') {
      return {
        schemaVersion: MONITORING_CONFIG_SCHEMA_VERSION,
        mode: 'local',
        revision: row.desiredRevision,
        generation: row.generation,
        digest: row.desiredDigest ?? localSnapshotDigest(),
        config: null,
      }
    }
    const checked = validateMonitoringConfig(row.desiredConfig)
    if (!checked.ok || !checked.config) {
      this.logger.error('agent.configuration.invalid_stored_config', {
        machineId: row.machineId,
        revision: row.desiredRevision,
      })
      return null
    }
    const config = normalizeMonitoringConfig(checked.config) as MonitoringConfig
    if (!row.desiredDigest) return null
    return {
      schemaVersion: MONITORING_CONFIG_SCHEMA_VERSION,
      mode: 'managed',
      revision: row.desiredRevision,
      generation: row.generation,
      digest: row.desiredDigest,
      config,
    }
  }

  private isSynchronized(row: MachineStateRow): boolean {
    if (row.desiredRevision < 1) return row.mode === 'local'
    return (
      row.appliedRevision === row.desiredRevision &&
      row.appliedGeneration === row.generation &&
      row.appliedDigest === row.desiredDigest &&
      (row.appliedStatus === 'applied' || row.appliedStatus === 'limited')
    )
  }

  private synchronizedStatus(row: MachineStateRow): AgentConfigurationDeliveryStatus {
    if (row.mode === 'local') return row.appliedStatus === 'limited' ? 'limited' : 'local'
    return row.appliedStatus === 'limited' ? 'limited' : 'synchronized'
  }

  private agentAhead(row: MachineStateRow): boolean {
    return (
      row.appliedGeneration === row.generation &&
      row.appliedRevision !== null &&
      row.appliedRevision > row.desiredRevision
    )
  }

  private retryTimeoutMs(retryCount: number): number {
    const exponent = Math.max(0, retryCount - 1)
    return Math.min(DELIVERY_ACK_TIMEOUT_MS * 2 ** exponent, DELIVERY_MAX_BACKOFF_MS)
  }

  /**
   * Called for an authenticated announcement after capabilities have been
   * recorded. Returns the single latest snapshot to embed in `hello_ok`, or
   * undefined when no snapshot should be sent. Never sends obsolete revisions.
   */
  prepareHello(
    machineId: string,
    capabilities: readonly string[],
    now = Date.now(),
  ): MonitoringConfigSnapshot | undefined {
    const row = this.getRow(machineId)
    if (!row) return undefined
    const supports = capabilities.includes(MONITORING_CONFIG_CAPABILITY)
    const previousStatus = row.deliveryStatus
    if (!supports) {
      this.updateRow(
        machineId,
        {
          deliveryStatus: 'unsupported',
          nextRetryAt: null,
          lastFailureCode: null,
          lastFailureRevision: null,
        },
        now,
        previousStatus === 'unsupported' ? undefined : 'capability',
      )
      return undefined
    }

    const capabilityChanged = previousStatus === 'unsupported'
    if (row.mode === 'local' && row.desiredRevision === 0) {
      // An observed active managed overlay on a locally-recorded machine must
      // stay actionable out-of-sync until an administrator decides.
      if (row.deliveryStatus === 'out-of-sync' && row.lastFailureCode === 'agent_ahead_of_server') {
        return undefined
      }
      this.updateRow(
        machineId,
        {
          deliveryStatus: 'local',
          nextRetryAt: null,
          retryCount: 0,
          lastAttemptAt: null,
          lastFailureCode: null,
          lastFailureRevision: null,
        },
        now,
        capabilityChanged ? 'capability' : 'local',
      )
      return undefined
    }

    // Always reconcile the latest snapshot on a fresh connection, even when
    // the server previously recorded an applied ack. This repairs a missing
    // or corrupted agent cache and lets the agent idempotently acknowledge an
    // equivalent snapshot without restarting collectors.

    if (this.agentAhead(row)) {
      const alreadyAhead =
        row.deliveryStatus === 'out-of-sync' &&
        row.lastFailureCode === 'agent_ahead_of_server' &&
        row.nextRetryAt === null
      this.updateRow(
        machineId,
        {
          deliveryStatus: 'out-of-sync',
          lastFailureCode: 'agent_ahead_of_server',
          lastFailureRevision: alreadyAhead
            ? (row.lastFailureRevision ?? row.desiredRevision)
            : row.desiredRevision,
          lastFailureAt: alreadyAhead ? row.lastFailureAt : now,
          nextRetryAt: null,
        },
        now,
        alreadyAhead ? undefined : 'out-of-sync',
      )
      return undefined
    }

    const snapshot = this.snapshotForRow(row)
    if (!snapshot) return undefined
    // A fresh connection still receives the latest snapshot for cache repair,
    // but an already synchronized or rejected revision must not rewrite status,
    // reset retry state, or trigger a redundant delivery attempt.
    if (this.isSynchronized(row) || row.deliveryStatus === 'rejected') {
      return snapshot
    }
    this.updateRow(
      machineId,
      {
        deliveryStatus: 'delivering',
        lastAttemptAt: now,
        nextRetryAt: null,
      },
      now,
    )
    return snapshot
  }

  /**
   * Reconciles the optional active managed-overlay summary in an agent
   * announcement. A server restored from an older database can believe a
   * machine is local while the agent still runs a managed overlay. Record the
   * discrepancy without sending a local snapshot or overwriting the agent's
   * configuration; an administrator must issue an explicit decision.
   */
  observeActiveState(
    machineId: string,
    reported: ActiveMonitoringConfig | undefined,
    now = Date.now(),
  ): void {
    if (reported?.mode !== 'managed') return
    const row = this.getRow(machineId)
    if (!row) return
    const localWithoutDesired = row.mode === 'local' && row.desiredRevision === 0
    const sameGenerationAhead =
      reported.generation === row.generation && reported.revision > row.desiredRevision
    if (!localWithoutDesired && !sameGenerationAhead) return
    const sameObservation =
      row.deliveryStatus === 'out-of-sync' &&
      row.lastFailureCode === 'agent_ahead_of_server' &&
      row.appliedRevision === reported.revision &&
      row.appliedGeneration === reported.generation &&
      row.appliedDigest === reported.digest &&
      row.appliedReasonCode === 'observed_active_on_announce'
    if (sameObservation) return
    const sameTriple =
      row.appliedRevision === reported.revision &&
      row.appliedGeneration === reported.generation &&
      row.appliedDigest === reported.digest
    this.updateRow(
      machineId,
      {
        appliedRevision: reported.revision,
        appliedGeneration: reported.generation,
        appliedDigest: reported.digest,
        appliedConfig: null,
        appliedAt: sameTriple ? (row.appliedAt ?? now) : now,
        appliedStatus: 'applied',
        appliedReasonCode: 'observed_active_on_announce',
        appliedLimitations: [],
        deliveryStatus: 'out-of-sync',
        lastFailureCode: 'agent_ahead_of_server',
        lastFailureRevision: reported.revision,
        lastFailureAt: now,
        retryCount: 0,
        nextRetryAt: null,
      },
      now,
      'out-of-sync',
    )
  }

  confirmHello(
    machineId: string,
    snapshot: MonitoringConfigSnapshot,
    sent: boolean,
    now = Date.now(),
  ): void {
    const row = this.getRow(machineId)
    if (!row) return
    if (
      row.desiredRevision !== snapshot.revision ||
      row.generation !== snapshot.generation ||
      row.desiredDigest !== snapshot.digest
    ) {
      // A newer administrative change landed while the hello was in flight.
      void this.publishMachine(machineId, now)
      return
    }
    // The snapshot was sent opportunistically for cache repair; keep the
    // existing synchronized/rejected state until the agent sends a new ack.
    if (this.isSynchronized(row) || row.deliveryStatus === 'rejected') return
    if (!sent) {
      this.updateRow(
        machineId,
        { deliveryStatus: 'pending-reconnect', nextRetryAt: null, lastAttemptAt: now },
        now,
        'delivered',
      )
      return
    }
    const retryCount = 1
    this.updateRow(
      machineId,
      {
        deliveryStatus: 'awaiting-ack',
        retryCount,
        nextRetryAt: now + this.retryTimeoutMs(retryCount),
        lastAttemptAt: now,
        lastFailureCode: null,
        lastFailureRevision: null,
      },
      now,
      'delivered',
    )
  }

  private simulateApplied(row: MachineStateRow, now: number): void {
    if (row.mode === 'local') {
      this.updateRow(
        row.machineId,
        {
          appliedRevision: row.desiredRevision,
          appliedGeneration: row.generation,
          appliedDigest: row.desiredDigest,
          appliedConfig: null,
          appliedAt: now,
          appliedStatus: 'applied',
          appliedReasonCode: 'applied',
          appliedLimitations: [],
          lastAckAt: now,
          deliveryStatus: 'local',
          retryCount: 0,
          nextRetryAt: null,
          lastFailureCode: null,
          lastFailureRevision: null,
        },
        now,
        'local',
      )
      return
    }
    const config = validateMonitoringConfig(row.desiredConfig)
    if (!config.ok || !config.config) return
    this.updateRow(
      row.machineId,
      {
        appliedRevision: row.desiredRevision,
        appliedGeneration: row.generation,
        appliedDigest: row.desiredDigest,
        appliedConfig: normalizeMonitoringConfig(config.config),
        appliedAt: now,
        appliedStatus: 'applied',
        appliedReasonCode: 'applied',
        appliedLimitations: [],
        lastAckAt: now,
        deliveryStatus: 'synchronized',
        retryCount: 0,
        nextRetryAt: null,
        lastFailureCode: null,
        lastFailureRevision: null,
      },
      now,
      'applied',
    )
  }

  /** Publishes only the current desired snapshot. Safe to call after every commit. */
  publishMachine(machineId: string, now = Date.now(), retry = false): void {
    const row = this.getRow(machineId)
    if (!row) return
    const machine = this.machines.getRow(machineId)
    if (!machine) return
    const supports = machine.capabilities.includes(MONITORING_CONFIG_CAPABILITY)
    if (!supports) {
      this.updateRow(
        machineId,
        {
          deliveryStatus: 'unsupported',
          nextRetryAt: null,
          lastFailureCode: null,
          lastFailureRevision: null,
        },
        now,
        row.deliveryStatus === 'unsupported' ? undefined : 'capability',
      )
      return
    }
    if (row.mode === 'local' && row.desiredRevision === 0) {
      this.updateRow(
        machineId,
        { deliveryStatus: 'local', nextRetryAt: null, retryCount: 0 },
        now,
        row.deliveryStatus === 'local' ? undefined : 'local',
      )
      return
    }
    if (this.isSynchronized(row)) {
      const status = this.synchronizedStatus(row)
      this.updateRow(
        machineId,
        {
          deliveryStatus: status,
          retryCount: 0,
          nextRetryAt: null,
          lastFailureCode: null,
          lastFailureRevision: null,
        },
        now,
        status === 'limited' ? 'limited' : status === 'local' ? 'local' : 'applied',
      )
      return
    }
    if (this.agentAhead(row)) {
      const alreadyAhead =
        row.deliveryStatus === 'out-of-sync' &&
        row.lastFailureCode === 'agent_ahead_of_server' &&
        row.nextRetryAt === null
      this.updateRow(
        machineId,
        {
          deliveryStatus: 'out-of-sync',
          lastFailureCode: 'agent_ahead_of_server',
          lastFailureRevision: alreadyAhead
            ? (row.lastFailureRevision ?? row.desiredRevision)
            : row.desiredRevision,
          lastFailureAt: alreadyAhead ? row.lastFailureAt : now,
          nextRetryAt: null,
        },
        now,
        alreadyAhead ? undefined : 'out-of-sync',
      )
      return
    }
    if (
      (this.config.demoMode || (this.config.simulatorEnabled && !this.config.isProduction)) &&
      machine.simulated
    ) {
      if (
        machine.status === 'offline' ||
        machine.status === 'disabled' ||
        machine.status === 'pending'
      ) {
        this.updateRow(
          machineId,
          { deliveryStatus: 'pending-reconnect', nextRetryAt: null },
          now,
          'delivered',
        )
        return
      }
      this.simulateApplied(row, now)
      return
    }
    const snapshot = this.snapshotForRow(row)
    if (!snapshot) {
      this.updateRow(
        machineId,
        {
          deliveryStatus: 'out-of-sync',
          lastFailureCode: 'invalid_persisted_config',
          lastFailureRevision: row.desiredRevision,
          lastFailureAt: now,
          nextRetryAt: null,
        },
        now,
        'out-of-sync',
      )
      return
    }
    if (!this.publisher) {
      this.updateRow(
        machineId,
        { deliveryStatus: 'pending-reconnect', nextRetryAt: null },
        now,
        'delivered',
      )
      return
    }
    try {
      assertExternalExecutionAllowed(this.config, 'agent-configuration-publish')
    } catch {
      this.updateRow(
        machineId,
        { deliveryStatus: 'pending-reconnect', nextRetryAt: null },
        now,
        'delivered',
      )
      return
    }

    const previousRetryCount = retry ? row.retryCount : Math.max(0, row.retryCount)
    const retryCount = retry ? previousRetryCount + 1 : 1
    if (retry && retryCount > DELIVERY_MAX_ATTEMPTS) {
      this.updateRow(
        machineId,
        {
          deliveryStatus: 'out-of-sync',
          lastFailureCode: 'ack_timeout',
          lastFailureRevision: row.desiredRevision,
          lastFailureAt: now,
          nextRetryAt: null,
        },
        now,
        'out-of-sync',
      )
      return
    }
    this.updateRow(
      machineId,
      {
        deliveryStatus: 'delivering',
        lastAttemptAt: now,
        nextRetryAt: null,
        retryCount,
      },
      now,
    )
    let sent = false
    try {
      sent = this.publisher(machineId, snapshot)
    } catch (error) {
      this.logger.warn('agent.configuration.publish_failed', {
        machineId,
        error: error instanceof Error ? error.message : String(error),
      })
    }
    if (!sent) {
      this.updateRow(
        machineId,
        { deliveryStatus: 'pending-reconnect', nextRetryAt: null, lastAttemptAt: now },
        now,
        'delivered',
      )
      return
    }
    this.updateRow(
      machineId,
      {
        deliveryStatus: 'awaiting-ack',
        lastAttemptAt: now,
        retryCount,
        nextRetryAt: now + this.retryTimeoutMs(retryCount),
      },
      now,
      retry ? 'retrying' : 'delivered',
    )
  }

  /** Single scanner for retries/recovery; never one timer per revision. */
  tick(now = Date.now()): void {
    const rows = this.db.select().from(agentConfigurationMachines).all()
    for (const row of rows) {
      if (row.deliveryStatus === 'awaiting-ack') {
        if (row.nextRetryAt === null) {
          this.updateRow(
            row.machineId,
            {
              nextRetryAt:
                (row.lastAttemptAt ?? now) + this.retryTimeoutMs(Math.max(1, row.retryCount)),
            },
            now,
          )
          continue
        }
        if (row.nextRetryAt > now) continue
        if (row.retryCount >= DELIVERY_MAX_ATTEMPTS) {
          this.updateRow(
            row.machineId,
            {
              deliveryStatus: 'out-of-sync',
              lastFailureCode: 'ack_timeout',
              lastFailureRevision: row.desiredRevision,
              lastFailureAt: now,
              nextRetryAt: null,
            },
            now,
            'out-of-sync',
          )
          continue
        }
        this.publishMachine(row.machineId, now, true)
      } else if (
        (row.deliveryStatus === 'pending' || row.deliveryStatus === 'delivering') &&
        row.nextRetryAt !== null &&
        row.nextRetryAt <= now
      ) {
        this.publishMachine(row.machineId, now, row.retryCount > 0)
      }
    }
  }

  recoverPending(now = Date.now()): void {
    this.db
      .update(agentConfigurationMachines)
      .set({ deliveryStatus: 'pending', nextRetryAt: now, updatedAt: now })
      .where(eq(agentConfigurationMachines.deliveryStatus, 'delivering'))
      .run()
    this.db
      .update(agentConfigurationMachines)
      .set({ deliveryStatus: 'pending', nextRetryAt: now, updatedAt: now })
      .where(eq(agentConfigurationMachines.deliveryStatus, 'pending'))
      .run()
  }

  private validLimitations(
    limitations: ConfigAppliedMessage['limitations'],
  ): { code: string; collector?: string; field?: string }[] {
    if (!limitations) return []
    const result: { code: string; collector?: string; field?: string }[] = []
    for (const item of limitations) {
      const parsed = ConfigLimitationSchema.safeParse(item)
      if (parsed.success) result.push(parsed.data)
    }
    return result
  }

  private parseReportedEffective(ack: ConfigAppliedMessage): MonitoringConfig | null {
    if (ack.effectiveConfig === undefined || ack.effectiveConfig === null) return null
    const checked = validateMonitoringConfig(ack.effectiveConfig)
    if (!checked.ok || !checked.config) return null
    return normalizeMonitoringConfig(checked.config) as MonitoringConfig
  }

  handleAck(machineId: string, ack: ConfigAppliedMessage, now = Date.now()): AckResult {
    const row = this.getRow(machineId)
    if (!row) return { accepted: false, reason: 'unknown_machine' }
    const capabilityValues: Partial<typeof agentConfigurationMachines.$inferInsert> = {}
    if (ack.supportedCollectors !== undefined) {
      const next = [...new Set(ack.supportedCollectors)]
      if (!isDeepStrictEqual(row.reportedSupportedCollectors ?? [], next)) {
        capabilityValues.reportedSupportedCollectors = next
      }
    }
    if (ack.activeCollectors !== undefined) {
      const next = [...new Set(ack.activeCollectors)]
      if (!isDeepStrictEqual(row.reportedActiveCollectors ?? [], next)) {
        capabilityValues.reportedActiveCollectors = next
      }
    }
    const capabilitiesChanged = Object.keys(capabilityValues).length > 0
    const limitations = this.validLimitations(ack.limitations)

    // Agent reports a revision newer than this server knows about (e.g. an
    // older database was restored). Recognize it before local revision lookup:
    // the old server may not have that revision row at all. Never let the
    // server overwrite it or claim synchronization until an operator issues a
    // new generation.
    if (ack.revision > row.desiredRevision) {
      const reportedEffective = this.parseReportedEffective(ack)
      const sameAhead =
        row.deliveryStatus === 'out-of-sync' &&
        row.lastFailureCode === 'agent_ahead_of_server' &&
        row.appliedRevision === ack.revision &&
        row.appliedGeneration === ack.generation &&
        row.appliedDigest === ack.digest &&
        row.appliedStatus === ack.status &&
        row.appliedReasonCode === ack.reasonCode &&
        isDeepStrictEqual(row.appliedLimitations ?? [], limitations) &&
        isDeepStrictEqual(row.appliedConfig ?? null, reportedEffective) &&
        row.retryCount === 0 &&
        row.nextRetryAt === null
      if (sameAhead) {
        if (capabilitiesChanged) this.updateRow(machineId, capabilityValues, now)
        return { accepted: true, reason: 'agent_ahead_of_server', duplicate: true }
      }
      this.updateRow(
        machineId,
        {
          ...capabilityValues,
          appliedRevision: ack.revision,
          appliedGeneration: ack.generation,
          appliedDigest: ack.digest,
          appliedConfig: reportedEffective,
          appliedAt: row.appliedRevision === ack.revision ? (row.appliedAt ?? now) : now,
          appliedStatus: ack.status,
          appliedReasonCode: ack.reasonCode,
          appliedLimitations: limitations,
          lastAckAt: now,
          deliveryStatus: 'out-of-sync',
          lastFailureCode: 'agent_ahead_of_server',
          lastFailureRevision: ack.revision,
          lastFailureAt: now,
          nextRetryAt: null,
          retryCount: 0,
        },
        now,
        'out-of-sync',
      )
      return { accepted: true, reason: 'agent_ahead_of_server' }
    }

    const revisionRow = this.db
      .select()
      .from(agentConfigurationRevisions)
      .where(eq(agentConfigurationRevisions.machineId, machineId))
      .all()
      .find((item) => item.revision === ack.revision)
    if (!revisionRow) return { accepted: false, reason: 'unknown_revision' }
    if (revisionRow.generation !== ack.generation) {
      return { accepted: false, reason: 'stale_generation' }
    }
    if (revisionRow.digest !== ack.digest) {
      if (revisionRow.generation === ack.generation && ack.revision === row.desiredRevision) {
        const reportedEffective = this.parseReportedEffective(ack)
        const sameConflict =
          row.deliveryStatus === 'out-of-sync' &&
          row.lastFailureCode === 'revision_conflict' &&
          row.lastFailureRevision === ack.revision &&
          row.appliedGeneration === ack.generation &&
          row.appliedDigest === ack.digest &&
          row.appliedStatus === ack.status &&
          isDeepStrictEqual(row.appliedConfig ?? null, reportedEffective) &&
          row.retryCount === 0 &&
          row.nextRetryAt === null
        if (sameConflict) {
          if (capabilitiesChanged) this.updateRow(machineId, capabilityValues, now)
          return { accepted: false, reason: 'digest_mismatch', duplicate: true }
        }
        this.updateRow(
          machineId,
          {
            ...capabilityValues,
            appliedRevision: ack.revision,
            appliedGeneration: ack.generation,
            appliedDigest: ack.digest,
            appliedConfig: reportedEffective,
            appliedAt: row.appliedDigest === ack.digest ? (row.appliedAt ?? now) : now,
            appliedStatus: ack.status,
            appliedReasonCode: ack.reasonCode,
            appliedLimitations: limitations,
            lastAckAt: now,
            deliveryStatus: 'out-of-sync',
            lastFailureCode: 'revision_conflict',
            lastFailureRevision: ack.revision,
            lastFailureAt: now,
            retryCount: 0,
            nextRetryAt: null,
          },
          now,
          'out-of-sync',
        )
        return { accepted: false, reason: 'digest_mismatch' }
      }
      return { accepted: false, reason: 'digest_mismatch' }
    }
    if (ack.generation !== row.generation) {
      return { accepted: false, reason: 'stale_generation' }
    }

    // Late ack for an older revision: record applied progress but never let it
    // mark the newer desired revision as applied.
    if (ack.revision < row.desiredRevision) {
      const shouldUpdateApplied =
        (ack.status === 'applied' || ack.status === 'limited') &&
        (row.appliedGeneration !== row.generation ||
          row.appliedRevision === null ||
          ack.revision >= row.appliedRevision)
      if (shouldUpdateApplied) {
        const appliedConfig =
          revisionRow.mode === 'managed' && revisionRow.effectiveConfig
            ? (revisionRow.effectiveConfig as unknown as MonitoringConfig)
            : null
        this.updateRow(
          machineId,
          {
            ...capabilityValues,
            appliedRevision: ack.revision,
            appliedGeneration: ack.generation,
            appliedDigest: ack.digest,
            appliedConfig,
            appliedAt: now,
            appliedStatus: ack.status,
            appliedReasonCode: ack.reasonCode,
            appliedLimitations: limitations,
            lastAckAt: now,
          },
          now,
        )
      } else if (capabilitiesChanged) {
        this.updateRow(machineId, { ...capabilityValues, lastAckAt: now }, now)
      }
      if (
        row.deliveryStatus !== 'awaiting-ack' &&
        row.deliveryStatus !== 'delivering' &&
        row.deliveryStatus !== 'pending-reconnect' &&
        row.deliveryStatus !== 'pending' &&
        row.deliveryStatus !== 'out-of-sync'
      ) {
        this.updateRow(machineId, { deliveryStatus: 'out-of-sync' }, now, 'out-of-sync')
      }
      return { accepted: false, reason: 'stale_revision' }
    }

    // ack.revision === row.desiredRevision
    if (ack.status === 'rejected') {
      const already =
        row.deliveryStatus === 'rejected' &&
        row.lastFailureCode === ack.reasonCode &&
        row.lastFailureRevision === ack.revision &&
        row.retryCount === 0 &&
        row.nextRetryAt === null
      if (already) {
        if (capabilitiesChanged) this.updateRow(machineId, capabilityValues, now)
        return { accepted: true, duplicate: true }
      }
      this.updateRow(
        machineId,
        {
          ...capabilityValues,
          lastAckAt: now,
          lastFailureCode: ack.reasonCode,
          lastFailureRevision: ack.revision,
          lastFailureAt: now,
          deliveryStatus: 'rejected',
          retryCount: 0,
          nextRetryAt: null,
        },
        now,
        'rejected',
      )
      return { accepted: true }
    }

    if (revisionRow.mode === 'local') {
      const status = ack.status === 'limited' ? 'limited' : 'local'
      const sameApplied =
        row.appliedRevision === ack.revision &&
        row.appliedGeneration === ack.generation &&
        row.appliedDigest === ack.digest
      const duplicate =
        sameApplied &&
        row.appliedStatus === ack.status &&
        row.appliedReasonCode === ack.reasonCode &&
        isDeepStrictEqual(row.appliedLimitations ?? [], limitations) &&
        row.appliedConfig === null &&
        row.deliveryStatus === status &&
        row.retryCount === 0 &&
        row.nextRetryAt === null &&
        row.lastFailureCode === null &&
        row.lastFailureRevision === null
      if (duplicate) {
        if (capabilitiesChanged) this.updateRow(machineId, capabilityValues, now)
        return { accepted: true, duplicate: true }
      }
      this.updateRow(
        machineId,
        {
          ...capabilityValues,
          appliedRevision: ack.revision,
          appliedGeneration: ack.generation,
          appliedDigest: ack.digest,
          appliedConfig: null,
          appliedAt: sameApplied ? (row.appliedAt ?? now) : now,
          appliedStatus: ack.status,
          appliedReasonCode: ack.reasonCode,
          appliedLimitations: limitations,
          lastAckAt: now,
          deliveryStatus: status,
          retryCount: 0,
          nextRetryAt: null,
          lastFailureCode: null,
          lastFailureRevision: null,
        },
        now,
        status === 'limited' ? 'limited' : 'local',
      )
      return { accepted: true, duplicate }
    }

    const desired = validateMonitoringConfig(row.desiredConfig)
    const desiredConfig =
      desired.ok && desired.config ? normalizeMonitoringConfig(desired.config) : null
    const reportedEffective = this.parseReportedEffective(ack)
    if (ack.effectiveConfig !== undefined && ack.effectiveConfig !== null && !reportedEffective) {
      const sameInvalid =
        row.deliveryStatus === 'out-of-sync' &&
        row.lastFailureCode === 'invalid_effective_config' &&
        row.lastFailureRevision === ack.revision &&
        row.retryCount === 0 &&
        row.nextRetryAt === null
      if (sameInvalid) {
        if (capabilitiesChanged) this.updateRow(machineId, capabilityValues, now)
        return { accepted: false, reason: 'invalid_effective_config', duplicate: true }
      }
      this.updateRow(
        machineId,
        {
          ...capabilityValues,
          lastAckAt: now,
          lastFailureCode: 'invalid_effective_config',
          lastFailureRevision: ack.revision,
          lastFailureAt: now,
          deliveryStatus: 'out-of-sync',
          retryCount: 0,
          nextRetryAt: null,
        },
        now,
        'out-of-sync',
      )
      return { accepted: false, reason: 'invalid_effective_config' }
    }
    const appliedConfig = reportedEffective ?? desiredConfig
    const effectiveMismatch =
      ack.status === 'applied' &&
      reportedEffective !== null &&
      desiredConfig !== null &&
      JSON.stringify(reportedEffective) !== JSON.stringify(desiredConfig)
    const deliveryStatus: AgentConfigurationDeliveryStatus = effectiveMismatch
      ? 'out-of-sync'
      : ack.status === 'limited'
        ? 'limited'
        : 'synchronized'
    const failureCode = effectiveMismatch ? 'effective_config_mismatch' : null
    const duplicate =
      row.appliedRevision === ack.revision &&
      row.appliedGeneration === ack.generation &&
      row.appliedDigest === ack.digest &&
      row.appliedStatus === ack.status &&
      row.appliedReasonCode === ack.reasonCode &&
      isDeepStrictEqual(row.appliedLimitations ?? [], limitations) &&
      isDeepStrictEqual(row.appliedConfig ?? null, appliedConfig) &&
      row.deliveryStatus === deliveryStatus &&
      row.retryCount === 0 &&
      row.nextRetryAt === null &&
      row.lastFailureCode === failureCode &&
      row.lastFailureRevision === (failureCode ? ack.revision : null)
    if (duplicate) {
      if (capabilitiesChanged) this.updateRow(machineId, capabilityValues, now)
      return { accepted: true, duplicate: true }
    }
    this.updateRow(
      machineId,
      {
        ...capabilityValues,
        appliedRevision: ack.revision,
        appliedGeneration: ack.generation,
        appliedDigest: ack.digest,
        appliedConfig,
        appliedAt: now,
        appliedStatus: ack.status,
        appliedReasonCode: ack.reasonCode,
        appliedLimitations: limitations,
        lastAckAt: now,
        deliveryStatus,
        retryCount: 0,
        nextRetryAt: null,
        lastFailureCode: failureCode,
        lastFailureRevision: failureCode ? ack.revision : null,
        lastFailureAt: failureCode ? now : null,
      },
      now,
      effectiveMismatch ? 'out-of-sync' : deliveryStatus === 'limited' ? 'limited' : 'applied',
    )
    return { accepted: true, duplicate: false }
  }

  /** Used by explicit machine reset to local to record a new removal revision. */
  markLocalRemovalDesired(row: MachineStateRow): void {
    void row
  }
}
