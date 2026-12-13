import type { Logger } from './logger.ts'
import type { SpeedtestService } from './services/speedtest.ts'

const DOWNLOAD_CHUNK_BYTES = 64 * 1024
const DOWNLOAD_PATTERN_BYTES = 256 * 1024

function ticketError(): Response {
  return Response.json(
    { error: { code: 'invalid_speedtest_ticket', message: 'Speedtest ticket is invalid' } },
    { status: 403, headers: { 'cache-control': 'no-store' } },
  )
}

/**
 * Public, one-time-ticket-gated transfer endpoints used by the Go agent.
 *
 * They are mounted on the agent ingress listener (the same listener agents use
 * for `/ws/agent`). The ticket ties every request to one active test, so these
 * endpoints cannot be used as an open bandwidth relay. Bytes and duration are
 * capped on both sides.
 */
export function createSpeedtestTransferHandler(service: SpeedtestService, logger: Logger) {
  return async function handleSpeedtestTransfer(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const testId = url.searchParams.get('test') ?? ''
    const token = url.searchParams.get('token') ?? ''
    const kind = url.pathname.endsWith('/latency')
      ? 'latency'
      : url.pathname.endsWith('/download')
        ? 'download'
        : url.pathname.endsWith('/upload')
          ? 'upload'
          : null
    if (!kind) return new Response('Not found', { status: 404 })
    if (!testId || !token) return ticketError()
    const expectedMethod = kind === 'upload' ? 'POST' : 'GET'
    if (request.method !== expectedMethod) {
      return new Response('Method not allowed', {
        status: 405,
        headers: { allow: expectedMethod, 'cache-control': 'no-store' },
      })
    }
    const ticket = service.authorizeTransfer(testId, token, kind)
    if (!ticket.ok) return ticketError()

    if (kind === 'latency') {
      return new Response('ok\n', {
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        },
      })
    }

    if (kind === 'download') {
      return downloadResponse(ticket.durationMs, ticket.maxBytes)
    }

    const declared = Number(request.headers.get('content-length') ?? Number.NaN)
    if (Number.isFinite(declared) && declared > ticket.maxBytes + 1024 * 1024) {
      return Response.json(
        { error: { code: 'payload_too_large', message: 'Upload exceeds the speedtest cap' } },
        { status: 413, headers: { 'cache-control': 'no-store' } },
      )
    }
    let bytes = 0
    try {
      const reader = request.body?.getReader()
      if (reader) {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          bytes += value.byteLength
          if (bytes > ticket.maxBytes + 1024 * 1024) {
            await reader.cancel()
            return Response.json(
              { error: { code: 'payload_too_large', message: 'Upload exceeds the speedtest cap' } },
              { status: 413, headers: { 'cache-control': 'no-store' } },
            )
          }
        }
      }
    } catch (error) {
      logger.warn('speedtest.upload.read_failed', {
        testId,
        error: error instanceof Error ? error.message : String(error),
      })
      return Response.json(
        { error: { code: 'upload_failed', message: 'Upload body could not be read' } },
        { status: 400, headers: { 'cache-control': 'no-store' } },
      )
    }
    return Response.json(
      { bytes },
      {
        headers: {
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        },
      },
    )
  }

  function downloadResponse(durationMs: number, maxBytes: number): Response {
    const pattern = new Uint8Array(DOWNLOAD_PATTERN_BYTES)
    crypto.getRandomValues(pattern)
    let sent = 0
    let started = 0
    const stream = new ReadableStream<Uint8Array>({
      start() {
        started = Date.now()
      },
      pull(controller) {
        if (sent >= maxBytes || Date.now() - started >= durationMs) {
          controller.close()
          return
        }
        const size = Math.min(DOWNLOAD_CHUNK_BYTES, maxBytes - sent)
        const offset = sent % DOWNLOAD_PATTERN_BYTES
        if (offset + size <= DOWNLOAD_PATTERN_BYTES) {
          controller.enqueue(pattern.slice(offset, offset + size))
        } else {
          const first = pattern.subarray(offset)
          const part = new Uint8Array(size)
          part.set(first)
          part.set(pattern.subarray(0, size - first.byteLength), first.byteLength)
          controller.enqueue(part)
        }
        sent += size
      },
    })
    return new Response(stream, {
      headers: {
        'content-type': 'application/octet-stream',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'x-accel-buffering': 'no',
      },
    })
  }
}
