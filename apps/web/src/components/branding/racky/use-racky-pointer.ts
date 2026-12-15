type PointerMoveHandler = (event: PointerEvent) => void
type PointerEndHandler = () => void

const moveHandlers = new Set<PointerMoveHandler>()
const endHandlers = new Set<PointerEndHandler>()
let attached = false

function emitEnd(): void {
  for (const handler of [...endHandlers]) handler()
}

function onWindowPointerMove(event: PointerEvent): void {
  for (const handler of [...moveHandlers]) handler(event)
}

function attach(): void {
  if (attached || typeof window === 'undefined') return
  attached = true
  window.addEventListener('pointermove', onWindowPointerMove, { passive: true })
  window.addEventListener('blur', emitEnd)
  document.documentElement.addEventListener('pointerleave', emitEnd)
}

function detachIfIdle(): void {
  if (!attached || moveHandlers.size > 0 || endHandlers.size > 0) return
  attached = false
  if (typeof window === 'undefined') return
  window.removeEventListener('pointermove', onWindowPointerMove)
  window.removeEventListener('blur', emitEnd)
  document.documentElement.removeEventListener('pointerleave', emitEnd)
}

/** Shares one passive pointermove listener across all interactive Racky instances. */
export function subscribePointer(onMove: PointerMoveHandler, onEnd: PointerEndHandler): () => void {
  attach()
  moveHandlers.add(onMove)
  endHandlers.add(onEnd)
  return () => {
    moveHandlers.delete(onMove)
    endHandlers.delete(onEnd)
    detachIfIdle()
  }
}
