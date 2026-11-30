import { createHash, randomUUID } from 'node:crypto'
import { isIP } from 'node:net'
import type { AppDatabase } from '@monitoring/database'
import {
  appSettings,
  latencyCurrent,
  latencyMeasurements,
  latencyRollups,
  latencyTargets,
  machines,
  networkInterfaces,
} from '@monitoring/database'
import type {
  LatencyCellDTO,
  LatencyHistoryDTO,
  LatencyHistoryPoint,
  LatencyMatrixDTO,
  LatencyReportMessage,
  LatencyTargetDTO,
} from '@monitoring/protocol'
import { and, desc, eq, gte, lte } from 'drizzle-orm'
import { isPrivateAddress } from '../auth/security.ts'
import type { AppConfig } from '../config.ts'
import type { EventBus } from '../events.ts'
import type { Logger } from '../logger.ts'

const BLOCKED_TARGETS = new Set([
  '169.254.169.254',
  '100.100.100.200',
  'metadata.google.internal',
  'fd00:ec2::254',
])

const ROLLUPS = [
  { resolution: '5m', seconds: 300, lookback: 6 * 3_600_000, source: 'raw' },
  { resolution: '1h', seconds: 3600, lookback: 3 * 86_400_000, source: '5m' },
  { resolution: '1d', seconds: 86_400, lookback: 40 * 86_400_000, source: '1h' },
] as const

export class LatencyError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 422 = 400,
  ) {
    super(message)
    this.name = 'LatencyError'
  }
}

export class LatencyService {
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(
    private readonly db: AppDatabase,
    private readonly sqlite: import('bun:sqlite').Database,
    private readonly config: AppConfig,
    private readonly bus: EventBus,
    private readonly logger: Logger,
  ) {}

  start(): void {
    if (!this.config.latencyEnabled || this.timer) return
    this.reconcileDefaults()
    setTimeout(() => void this.safeRollup(), 10_000)
    this.timer = setInterval(() => void this.safeRollup(), 60_000)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private async safeRollup(): Promise<void> {
    try {
      this.reconcileDefaults()
      this.rollup()
      this.prune()
    } catch (error) {
      this.logger.error('latency.rollup.failed', {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  reconcileDefaults(): number {
    if (!this.config.latencyEnabled) return 0
    const machineRows = this.db
      .select({
        id: machines.id,
        status: machines.status,
        monitoringEnabled: machines.monitoringEnabled,
        ipAddresses: machines.ipAddresses,
      })
      .from(machines)
      .all()
    const eligible = machineRows.filter(
      (row) =>
        row.monitoringEnabled &&
        row.status !== 'pending' &&
        row.status !== 'disabled' &&
        row.status !== 'maintenance',
    )
    const addresses = new Map<string, string[]>()
    for (const row of eligible) {
      const values = row.ipAddresses.map(tailscaleIpv4).filter((value): value is string => !!value)
      if (values.length) addresses.set(row.id, [...new Set(values)])
    }
    const interfaceRows = this.db
      .select({ machineId: networkInterfaces.machineId, addresses: networkInterfaces.addresses })
      .from(networkInterfaces)
      .all()
    for (const row of interfaceRows) {
      if (!addresses.has(row.machineId)) continue
      const values = (row.addresses ?? [])
        .map((address) => tailscaleIpv4(address.split('/')[0]?.split('%')[0] ?? ''))
        .filter((value): value is string => !!value)
      if (!values.length) continue
      const current = addresses.get(row.machineId) ?? []
      addresses.set(row.machineId, [...new Set([...current, ...values])])
    }
    if (eligible.length < 2) return 0

    const existingRows = this.db.select().from(latencyTargets).all()
    const firstRun = !this.db
      .select()
      .from(appSettings)
      .where(eq(appSettings.key, 'latency_defaults_initialized'))
      .get()
    const changedSources = new Set<string>()
    let changes = 0
    const now = Date.now()
    this.db.transaction((tx) => {
      for (const source of eligible) {
        for (const target of eligible) {
          if (source.id === target.id) continue
          const address = addresses.get(target.id)?.[0]
          const pairRows = existingRows.filter(
            (row) => row.sourceMachineId === source.id && row.targetMachineId === target.id,
          )
          if (!address) continue
          const exact = pairRows.find(
            (row) =>
              row.transport === 'tailscale' &&
              row.method === 'tailscale' &&
              row.address === address,
          )
          if (exact) {
            if (!exact.isDefault) {
              tx.update(latencyTargets)
                .set({ isDefault: true, enabled: true, updatedAt: now })
                .where(eq(latencyTargets.id, exact.id))
                .run()
              if (!exact.enabled) changedSources.add(source.id)
              changes += 1
            }
            for (const duplicate of pairRows.filter(
              (row) => row.isDefault && row.id !== exact.id,
            )) {
              tx.delete(latencyTargets).where(eq(latencyTargets.id, duplicate.id)).run()
              if (duplicate.enabled) changedSources.add(source.id)
              changes += 1
            }
            continue
          }
          const currentDefault = pairRows.find((row) => row.isDefault)
          if (currentDefault) {
            if (currentDefault.address !== address) {
              tx.update(latencyTargets)
                .set({ address, updatedAt: now })
                .where(eq(latencyTargets.id, currentDefault.id))
                .run()
              changedSources.add(source.id)
              changes += 1
            }
            for (const duplicate of pairRows.filter(
              (row) => row.isDefault && row.id !== currentDefault.id,
            )) {
              tx.delete(latencyTargets).where(eq(latencyTargets.id, duplicate.id)).run()
              changes += 1
            }
            continue
          }
          tx.insert(latencyTargets)
            .values({
              id: randomUUID(),
              sourceMachineId: source.id,
              targetMachineId: target.id,
              transport: 'tailscale',
              address,
              method: 'tailscale',
              port: null,
              enabled: true,
              isDefault: true,
              createdBy: null,
              createdAt: now,
              updatedAt: now,
            })
            .onConflictDoNothing()
            .run()
          changedSources.add(source.id)
          changes += 1
        }
      }
      if (firstRun) {
        const disabledDefaults = tx
          .select()
          .from(latencyTargets)
          .where(and(eq(latencyTargets.isDefault, true), eq(latencyTargets.enabled, false)))
          .all()
        if (disabledDefaults.length) {
          tx.update(latencyTargets)
            .set({ enabled: true, updatedAt: now })
            .where(and(eq(latencyTargets.isDefault, true), eq(latencyTargets.enabled, false)))
            .run()
          for (const row of disabledDefaults) {
            changedSources.add(row.sourceMachineId)
            changes += 1
          }
        }
        tx.insert(appSettings)
          .values({ key: 'latency_defaults_initialized', value: { at: now } })
          .onConflictDoUpdate({
            target: appSettings.key,
            set: { value: { at: now } },
          })
          .run()
      }
    })
    for (const sourceMachineId of changedSources) {
      this.bus.emit('latency.plan.changed', { sourceMachineId })
    }
    if (changes > 0) this.logger.info('latency.defaults.reconciled', { changes })
    return changes
  }

  targets(sourceMachineId?: string): LatencyTargetDTO[] {
    const rows = sourceMachineId
      ? this.db
          .select()
          .from(latencyTargets)
          .where(eq(latencyTargets.sourceMachineId, sourceMachineId))
          .all()
      : this.db.select().from(latencyTargets).all()
    const names = new Map(
      this.db
        .select({ id: machines.id, name: machines.displayName })
        .from(machines)
        .all()
        .map((row) => [row.id, row.name]),
    )
    return rows.map((row) => ({
      id: row.id,
      sourceMachineId: row.sourceMachineId,
      sourceName: names.get(row.sourceMachineId) ?? row.sourceMachineId,
      targetMachineId: row.targetMachineId,
      targetName: names.get(row.targetMachineId) ?? row.targetMachineId,
      transport: row.transport,
      address: row.address,
      method: row.method,
      port: row.port,
      enabled: row.enabled,
      isDefault: row.isDefault,
      createdAt: row.createdAt,
    }))
  }

  planFor(sourceMachineId: string): {
    revision: string
    targets: Array<{
      targetMachineId: string
      transport: string
      method: string
      address: string
      port: number | null
      intervalSeconds: number
      offsetSeconds: number
    }>
  } {
    if (!this.config.latencyEnabled) return { revision: 'disabled', targets: [] }
    const rows = this.db
      .select()
      .from(latencyTargets)
      .where(
        and(eq(latencyTargets.sourceMachineId, sourceMachineId), eq(latencyTargets.enabled, true)),
      )
      .limit(64)
      .all()
    const targets = rows.filter((row) => {
      const target = this.db
        .select({
          status: machines.status,
          monitoringEnabled: machines.monitoringEnabled,
        })
        .from(machines)
        .where(eq(machines.id, row.targetMachineId))
        .get()
      return Boolean(
        target?.monitoringEnabled &&
          target.status !== 'pending' &&
          target.status !== 'disabled' &&
          target.status !== 'maintenance',
      )
    })
    const revision = createHash('sha256')
      .update(
        `${this.config.latencyIntervalSeconds}:${targets
          .map((row) => `${row.id}:${row.updatedAt}`)
          .sort()
          .join(',')}`,
      )
      .digest('base64url')
      .slice(0, 32)
    return {
      revision,
      targets: targets.map((row) => ({
        targetMachineId: row.targetMachineId,
        transport: row.transport,
        method: row.method,
        address: row.address,
        port: row.port,
        intervalSeconds: this.config.latencyIntervalSeconds,
        offsetSeconds: offsetFor(sourceMachineId, row.targetMachineId),
      })),
    }
  }

  addTarget(input: {
    sourceMachineId: string
    targetMachineId: string
    transport: string
    address: string
    method: string
    port?: number | null
    actor: string
  }): LatencyTargetDTO {
    if (!this.config.latencyEnabled)
      throw new LatencyError('latency_disabled', 'Latency monitoring is disabled')
    if (input.sourceMachineId === input.targetMachineId) {
      throw new LatencyError('invalid_target', 'Source and target must differ')
    }
    if (!['tailscale', 'lan', 'private', 'public'].includes(input.transport)) {
      throw new LatencyError('invalid_transport', 'Invalid network transport')
    }
    if (!['icmp', 'tcp', 'tailscale'].includes(input.method)) {
      throw new LatencyError('invalid_method', 'Invalid measurement method')
    }
    if (!isIP(input.address))
      throw new LatencyError('invalid_address', 'Address must be a literal IP')
    if (BLOCKED_TARGETS.has(input.address.toLowerCase())) {
      throw new LatencyError('blocked_target', 'This address is not permitted', 403)
    }
    const source = this.requireMachine(input.sourceMachineId)
    const target = this.requireMachine(input.targetMachineId)
    if (input.transport !== 'public' && !isPrivateAddress(input.address)) {
      throw new LatencyError('address_not_private', 'Private transports require a private address')
    }
    if (input.transport === 'tailscale' && !isTailscaleAddress(input.address)) {
      throw new LatencyError(
        'address_not_tailscale',
        'Tailscale transport requires a tailnet address',
      )
    }
    if (input.method === 'tcp') {
      if (!input.port || input.port < 1 || input.port > 65535) {
        throw new LatencyError('invalid_port', 'TCP measurements require an authorized port')
      }
    } else if (input.port) {
      throw new LatencyError('invalid_port', 'Only TCP measurements accept a port')
    }
    this.assertAddressBelongsToTarget(target.id, input.address)
    void source
    const now = Date.now()
    const inserted = this.db
      .insert(latencyTargets)
      .values({
        id: randomUUID(),
        sourceMachineId: input.sourceMachineId,
        targetMachineId: input.targetMachineId,
        transport: input.transport,
        address: input.address,
        method: input.method,
        port: input.method === 'tcp' ? (input.port ?? null) : null,
        enabled: true,
        createdBy: input.actor,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .run()
    if ((inserted as unknown as { changes?: number }).changes === 0) {
      throw new LatencyError('target_exists', 'This measurement target already exists', 409)
    }
    this.bus.emit('latency.plan.changed', { sourceMachineId: input.sourceMachineId })
    return this.targets(input.sourceMachineId).find(
      (row) =>
        row.targetMachineId === input.targetMachineId &&
        row.transport === input.transport &&
        row.address === input.address &&
        row.method === input.method,
    ) as LatencyTargetDTO
  }

  setTargetEnabled(id: string, enabled: boolean, actor: string): LatencyTargetDTO {
    const row = this.db.select().from(latencyTargets).where(eq(latencyTargets.id, id)).get()
    if (!row) throw new LatencyError('target_not_found', 'Latency target not found', 404)
    this.db
      .update(latencyTargets)
      .set({ enabled, updatedAt: Date.now() })
      .where(eq(latencyTargets.id, id))
      .run()
    void actor
    this.bus.emit('latency.plan.changed', { sourceMachineId: row.sourceMachineId })
    return this.targets(row.sourceMachineId).find((target) => target.id === id) as LatencyTargetDTO
  }

  removeTarget(id: string): void {
    const row = this.db.select().from(latencyTargets).where(eq(latencyTargets.id, id)).get()
    if (!row) throw new LatencyError('target_not_found', 'Latency target not found', 404)
    if (row.isDefault) {
      throw new LatencyError(
        'default_target',
        'Default Tailscale targets are managed automatically. Disable it instead.',
        409,
      )
    }
    this.db.delete(latencyTargets).where(eq(latencyTargets.id, id)).run()
    this.bus.emit('latency.plan.changed', { sourceMachineId: row.sourceMachineId })
  }

  ingest(
    sourceMachineId: string,
    report: LatencyReportMessage,
    sessionId: string,
  ): { accepted: number; rejected: number } {
    const now = Date.now()
    let accepted = 0
    let rejected = 0
    for (const measurement of report.measurements.slice(0, 64)) {
      if (measurement.observedAt > now + 120_000) {
        rejected += 1
        continue
      }
      const target = this.db
        .select()
        .from(latencyTargets)
        .where(
          and(
            eq(latencyTargets.sourceMachineId, sourceMachineId),
            eq(latencyTargets.targetMachineId, measurement.targetMachineId),
            eq(latencyTargets.enabled, true),
          ),
        )
        .all()
        .find(
          (row) =>
            row.address === measurement.address &&
            row.method === measurement.method &&
            row.transport === measurement.transport,
        )
      if (!target) {
        rejected += 1
        continue
      }
      try {
        this.db.transaction((tx) => {
          tx.insert(latencyMeasurements)
            .values({
              sourceMachineId,
              targetMachineId: measurement.targetMachineId,
              transport: measurement.transport,
              method: measurement.method,
              address: measurement.address,
              observedAt: measurement.observedAt,
              receivedAt: now,
              minRttMs: measurement.minRttMs,
              avgRttMs: measurement.avgRttMs,
              maxRttMs: measurement.maxRttMs,
              jitterMs: measurement.jitterMs,
              packetLossPct: measurement.packetLossPct,
              probeCount: measurement.probeCount,
              successCount: measurement.successCount,
              reachable: measurement.reachable,
              directConnection: measurement.directConnection,
              relayed: measurement.relayed,
              error: measurement.error,
              sessionId,
            })
            .onConflictDoNothing()
            .run()
          const current = tx
            .select()
            .from(latencyCurrent)
            .where(
              and(
                eq(latencyCurrent.sourceMachineId, sourceMachineId),
                eq(latencyCurrent.targetMachineId, measurement.targetMachineId),
                eq(latencyCurrent.method, measurement.method),
                eq(latencyCurrent.address, measurement.address),
              ),
            )
            .get()
          if (!current || measurement.observedAt > (current.lastAttemptAt ?? 0)) {
            const values = {
              sourceMachineId,
              targetMachineId: measurement.targetMachineId,
              transport: measurement.transport,
              method: measurement.method,
              address: measurement.address,
              observedAt: measurement.observedAt,
              receivedAt: now,
              minRttMs: measurement.minRttMs,
              avgRttMs: measurement.avgRttMs,
              maxRttMs: measurement.maxRttMs,
              jitterMs: measurement.jitterMs,
              packetLossPct: measurement.packetLossPct,
              probeCount: measurement.probeCount,
              successCount: measurement.successCount,
              reachable: measurement.reachable,
              directConnection: measurement.directConnection,
              relayed: measurement.relayed,
              error: measurement.error,
              lastSuccessAt: measurement.reachable
                ? measurement.observedAt
                : (current?.lastSuccessAt ?? null),
              lastAttemptAt: measurement.observedAt,
              updatedAt: now,
            }
            tx.insert(latencyCurrent)
              .values(values)
              .onConflictDoUpdate({
                target: [
                  latencyCurrent.sourceMachineId,
                  latencyCurrent.targetMachineId,
                  latencyCurrent.method,
                  latencyCurrent.address,
                ],
                set: values,
              })
              .run()
          }
        })
        accepted += 1
      } catch (error) {
        rejected += 1
        this.logger.warn('latency.ingest.failed', {
          sourceMachineId,
          targetMachineId: measurement.targetMachineId,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    if (accepted > 0) {
      const cell = this.cellFor(sourceMachineId, report.measurements[0]?.targetMachineId ?? '')
      if (cell) this.bus.emit('latency.changed', { cell })
    }
    return { accepted, rejected }
  }

  cellFor(sourceMachineId: string, targetMachineId: string): LatencyCellDTO | null {
    const row = this.db
      .select()
      .from(latencyCurrent)
      .where(
        and(
          eq(latencyCurrent.sourceMachineId, sourceMachineId),
          eq(latencyCurrent.targetMachineId, targetMachineId),
        ),
      )
      .orderBy(desc(latencyCurrent.lastAttemptAt))
      .get()
    if (!row) return null
    return this.cell(row)
  }

  matrix(
    options: { transport?: string; sourceIds?: string[]; targetIds?: string[] } = {},
  ): LatencyMatrixDTO {
    const now = Date.now()
    const staleAfterMs = Math.max(180_000, this.config.latencyIntervalSeconds * 3_000)
    const transport = options.transport ?? 'tailscale'
    const machineRows = this.db
      .select({
        id: machines.id,
        displayName: machines.displayName,
        hostname: machines.hostname,
        status: machines.status,
        availabilityPolicy: machines.availabilityPolicy,
        category: machines.category,
        managementEnabled: machines.managementEnabled,
      })
      .from(machines)
      .all()
      .filter((row) => {
        if (row.status === 'pending' || row.status === 'disabled') return false
        if (options.sourceIds?.length && !options.sourceIds.includes(row.id)) return false
        return true
      })
    const selected = options.targetIds?.length
      ? machineRows.filter((row) => options.targetIds?.includes(row.id))
      : machineRows
    const allowed = new Set(selected.map((row) => row.id))
    const currentRows = this.db
      .select()
      .from(latencyCurrent)
      .all()
      .filter(
        (row) =>
          allowed.has(row.sourceMachineId) &&
          allowed.has(row.targetMachineId) &&
          (transport === 'all' || row.transport === transport),
      )
    const latest = new Map<string, (typeof currentRows)[number]>()
    for (const row of currentRows) {
      const key = `${row.sourceMachineId}:${row.targetMachineId}`
      const existing = latest.get(key)
      if (!existing || (row.lastAttemptAt ?? 0) > (existing.lastAttemptAt ?? 0))
        latest.set(key, row)
    }
    const targetRows = this.targets().filter(
      (row) =>
        allowed.has(row.sourceMachineId) &&
        allowed.has(row.targetMachineId) &&
        row.enabled &&
        (transport === 'all' || row.transport === transport),
    )
    const configured = new Set(
      targetRows.map((row) => `${row.sourceMachineId}:${row.targetMachineId}`),
    )
    const cells: LatencyCellDTO[] = []
    for (const source of selected) {
      for (const target of selected) {
        if (source.id === target.id) continue
        const key = `${source.id}:${target.id}`
        const row = latest.get(key)
        if (!row) {
          cells.push({
            sourceMachineId: source.id,
            targetMachineId: target.id,
            transport: null,
            method: null,
            address: null,
            observedAt: null,
            receivedAt: null,
            minRttMs: null,
            avgRttMs: null,
            maxRttMs: null,
            jitterMs: null,
            packetLossPct: null,
            probeCount: 0,
            successCount: 0,
            reachable: null,
            directConnection: null,
            relayed: null,
            error: null,
            lastSuccessAt: null,
            stale: false,
            unsupported: false,
            configured: configured.has(key),
          })
          continue
        }
        cells.push(
          this.cell({
            ...row,
            lastAttemptAt: row.lastAttemptAt ?? 0,
            // The matrix is always relative to the requested transport.
            transport: row.transport,
            stale: now - (row.lastAttemptAt ?? 0) > staleAfterMs,
            configured: configured.has(key),
          } as typeof row),
        )
      }
    }
    return {
      serverTime: now,
      transport,
      method: 'tcp',
      staleAfterMs,
      machines: selected.map((row) => ({
        id: row.id,
        displayName: row.displayName,
        hostname: row.hostname,
        status: row.status,
        expectedOffline:
          row.availabilityPolicy !== 'always-online' &&
          row.availabilityPolicy !== 'scheduled' &&
          row.availabilityPolicy !== 'maintenance',
      })),
      cells,
      targets: targetRows,
    }
  }

  history(input: {
    sourceMachineId: string
    targetMachineId: string
    transport?: string
    method?: string
    from: number
    to: number
    resolution?: string
  }): LatencyHistoryDTO {
    const span = input.to - input.from
    const resolution =
      input.resolution && input.resolution !== 'auto'
        ? input.resolution
        : span <= 6 * 3_600_000
          ? 'raw'
          : span <= 2 * 86_400_000
            ? '5m'
            : span <= 30 * 86_400_000
              ? '1h'
              : '1d'
    let points: LatencyHistoryPoint[]
    if (resolution === 'raw') {
      points = this.db
        .select()
        .from(latencyMeasurements)
        .where(
          and(
            eq(latencyMeasurements.sourceMachineId, input.sourceMachineId),
            eq(latencyMeasurements.targetMachineId, input.targetMachineId),
            input.transport ? eq(latencyMeasurements.transport, input.transport) : undefined,
            input.method ? eq(latencyMeasurements.method, input.method) : undefined,
            gte(latencyMeasurements.observedAt, input.from),
            lte(latencyMeasurements.observedAt, input.to),
          ),
        )
        .orderBy(latencyMeasurements.observedAt)
        .limit(3000)
        .all()
        .map((row) => ({
          t: row.observedAt,
          min: row.minRttMs,
          avg: row.avgRttMs,
          max: row.maxRttMs,
          jitter: row.jitterMs,
          loss: row.packetLossPct,
          probes: row.probeCount,
          success: row.successCount,
          reachable: row.reachable,
        }))
    } else {
      points = this.db
        .select()
        .from(latencyRollups)
        .where(
          and(
            eq(latencyRollups.sourceMachineId, input.sourceMachineId),
            eq(latencyRollups.targetMachineId, input.targetMachineId),
            input.transport ? eq(latencyRollups.transport, input.transport) : undefined,
            input.method ? eq(latencyRollups.method, input.method) : undefined,
            eq(latencyRollups.resolution, resolution),
            gte(latencyRollups.bucket, input.from),
            lte(latencyRollups.bucket, input.to),
          ),
        )
        .orderBy(latencyRollups.bucket)
        .limit(3000)
        .all()
        .map((row) => ({
          t: row.bucket,
          min: row.minRttMs,
          avg: row.avgRttMs,
          max: row.maxRttMs,
          jitter: row.jitterMs,
          loss: row.packetLossPct,
          probes: row.probeCount,
          success: row.successCount,
          reachable: row.reachableCount > 0,
        }))
    }
    return {
      sourceMachineId: input.sourceMachineId,
      targetMachineId: input.targetMachineId,
      transport: input.transport ?? 'all',
      method: input.method ?? 'all',
      from: input.from,
      to: input.to,
      resolution,
      points,
    }
  }

  rollup(): void {
    const now = Date.now()
    for (const spec of ROLLUPS) {
      const cutoff = now - spec.lookback
      if (spec.source === 'raw') {
        this.sqlite
          .query(
            `INSERT INTO latency_rollups
              (source_machine_id,target_machine_id,transport,method,resolution,bucket,
               min_rtt_ms,avg_rtt_ms,max_rtt_ms,jitter_ms,packet_loss_pct,
               probe_count,success_count,reachable_count,sample_count,coverage_ms)
             SELECT source_machine_id,target_machine_id,transport,method,?,
               (observed_at / ?) * ?,
               MIN(min_rtt_ms), AVG(avg_rtt_ms), MAX(max_rtt_ms), AVG(jitter_ms),
               SUM(COALESCE(packet_loss_pct, 0) * probe_count) / NULLIF(SUM(probe_count), 0),
               SUM(probe_count), SUM(success_count), SUM(CASE WHEN reachable THEN 1 ELSE 0 END),
               COUNT(*), MAX(observed_at) - MIN(observed_at)
             FROM latency_measurements WHERE observed_at >= ?
             GROUP BY source_machine_id,target_machine_id,transport,method,(observed_at / ?)
             ON CONFLICT(source_machine_id,target_machine_id,method,resolution,bucket) DO UPDATE SET
               transport=excluded.transport,min_rtt_ms=excluded.min_rtt_ms,avg_rtt_ms=excluded.avg_rtt_ms,
               max_rtt_ms=excluded.max_rtt_ms,jitter_ms=excluded.jitter_ms,
               packet_loss_pct=excluded.packet_loss_pct,probe_count=excluded.probe_count,
               success_count=excluded.success_count,reachable_count=excluded.reachable_count,
               sample_count=excluded.sample_count,coverage_ms=excluded.coverage_ms`,
          )
          .run(
            spec.resolution,
            spec.seconds * 1000,
            spec.seconds * 1000,
            cutoff,
            spec.seconds * 1000,
          )
      } else {
        this.sqlite
          .query(
            `INSERT INTO latency_rollups
              (source_machine_id,target_machine_id,transport,method,resolution,bucket,
               min_rtt_ms,avg_rtt_ms,max_rtt_ms,jitter_ms,packet_loss_pct,
               probe_count,success_count,reachable_count,sample_count,coverage_ms)
             SELECT source_machine_id,target_machine_id,transport,method,?,
               (bucket / ?) * ?,
               MIN(min_rtt_ms), AVG(avg_rtt_ms), MAX(max_rtt_ms), AVG(jitter_ms),
               SUM(COALESCE(packet_loss_pct, 0) * probe_count) / NULLIF(SUM(probe_count), 0),
               SUM(probe_count), SUM(success_count), SUM(reachable_count), SUM(sample_count),
               MAX(bucket) - MIN(bucket)
             FROM latency_rollups WHERE resolution = ? AND bucket >= ?
             GROUP BY source_machine_id,target_machine_id,transport,method,(bucket / ?)
             ON CONFLICT(source_machine_id,target_machine_id,method,resolution,bucket) DO UPDATE SET
               transport=excluded.transport,min_rtt_ms=excluded.min_rtt_ms,avg_rtt_ms=excluded.avg_rtt_ms,
               max_rtt_ms=excluded.max_rtt_ms,jitter_ms=excluded.jitter_ms,
               packet_loss_pct=excluded.packet_loss_pct,probe_count=excluded.probe_count,
               success_count=excluded.success_count,reachable_count=excluded.reachable_count,
               sample_count=excluded.sample_count,coverage_ms=excluded.coverage_ms`,
          )
          .run(
            spec.resolution,
            spec.seconds * 1000,
            spec.seconds * 1000,
            spec.source,
            cutoff,
            spec.seconds * 1000,
          )
      }
    }
  }

  prune(): void {
    const now = Date.now()
    this.sqlite
      .query('DELETE FROM latency_measurements WHERE observed_at < ?')
      .run(now - this.config.latencyRawRetentionHours * 3_600_000)
    const cuts = [
      ['5m', this.config.latencyFiveMinuteRetentionDays],
      ['1h', this.config.latencyHourlyRetentionDays],
      ['1d', this.config.latencyDailyRetentionDays],
    ] as const
    for (const [resolution, days] of cuts) {
      this.sqlite
        .query('DELETE FROM latency_rollups WHERE resolution = ? AND bucket < ?')
        .run(resolution, now - days * 86_400_000)
    }
  }

  private cell(
    row: typeof latencyCurrent.$inferSelect & {
      stale?: boolean
      configured?: boolean
    },
  ): LatencyCellDTO {
    const staleAfterMs = Math.max(180_000, this.config.latencyIntervalSeconds * 3_000)
    return {
      sourceMachineId: row.sourceMachineId,
      targetMachineId: row.targetMachineId,
      transport: row.transport,
      method: row.method,
      address: row.address,
      observedAt: row.observedAt,
      receivedAt: row.receivedAt,
      minRttMs: row.minRttMs,
      avgRttMs: row.avgRttMs,
      maxRttMs: row.maxRttMs,
      jitterMs: row.jitterMs,
      packetLossPct: row.packetLossPct,
      probeCount: row.probeCount,
      successCount: row.successCount,
      reachable: row.reachable,
      directConnection: row.directConnection,
      relayed: row.relayed,
      error: row.error,
      lastSuccessAt: row.lastSuccessAt,
      stale: row.stale ?? Date.now() - (row.lastAttemptAt ?? 0) > staleAfterMs,
      unsupported: Boolean(row.error?.toLowerCase().startsWith('unsupported')),
      configured: row.configured ?? true,
    }
  }

  private requireMachine(id: string) {
    const row = this.db.select().from(machines).where(eq(machines.id, id)).get()
    if (!row) throw new LatencyError('machine_not_found', 'Machine not found', 404)
    return row
  }

  private assertAddressBelongsToTarget(machineId: string, address: string): void {
    const row = this.db.select().from(machines).where(eq(machines.id, machineId)).get()
    if (row?.ipAddresses.includes(address)) return
    const interfaces = this.db
      .select({ addresses: networkInterfaces.addresses })
      .from(networkInterfaces)
      .where(eq(networkInterfaces.machineId, machineId))
      .all()
    const known = new Set(
      interfaces
        .flatMap((entry) => entry.addresses ?? [])
        .map((entry) => entry.split('/')[0]?.split('%')[0])
        .filter(Boolean),
    )
    if (known.has(address)) return
    throw new LatencyError(
      'address_not_discovered',
      'The address is not present in the target machine inventory',
      422,
    )
  }
}

function isTailscaleAddress(address: string): boolean {
  if (address.startsWith('100.')) {
    const second = Number(address.split('.')[1])
    return second >= 64 && second <= 127
  }
  return address.toLowerCase().startsWith('fd7a:115c:a1e0:')
}

function tailscaleIpv4(address: string): string | null {
  if (!address || isIP(address) !== 4) return null
  if (!isTailscaleAddress(address)) return null
  if (BLOCKED_TARGETS.has(address.toLowerCase())) return null
  return address
}

function offsetFor(source: string, target: string): number {
  let hash = 0
  for (const char of `${source}:${target}`) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return hash % 3600
}
