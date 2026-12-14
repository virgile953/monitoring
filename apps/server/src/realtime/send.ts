import type { Logger } from '../logger.ts'

export const MAX_QUEUED_BYTES = 1_500_000

export type SendableSocket = {
  send(data: string): void
  close(code?: number, reason?: string): void
  getBufferedAmount?: () => number
}

export function safeSend(
  ws: SendableSocket,
  message: unknown,
  logger: Logger,
  maxQueuedBytes = MAX_QUEUED_BYTES,
  serialize: (message: unknown) => string = JSON.stringify,
): void {
  try {
    const buffered = ws.getBufferedAmount?.() ?? 0
    if (buffered > maxQueuedBytes) {
      ws.close(1013, 'client too slow')
      return
    }
    ws.send(serialize(message))
  } catch (error) {
    logger.warn('websocket.send.failed', {
      error: error instanceof Error ? error.message : String(error),
    })
    try {
      ws.close(1011, 'send failed')
    } catch {}
  }
}
