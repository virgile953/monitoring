import { type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import type {
  RackyInteraction,
  RackyMotionMode,
  RackyMotionPreference,
  RackyReaction,
  RackyStatus,
} from './racky.types'
import {
  computePointerLook,
  pointerCssValues,
  RACKY_REACTION_DURATION_MS,
  RACKY_REACTION_PRIORITY,
  resolveRackyMotionMode,
  shouldAcceptReaction,
} from './racky-motion'
import { subscribePointer } from './use-racky-pointer'
import { useDocumentVisibility, usePrefersReducedMotion } from './use-racky-preferences'

export function useDocumentVisible(): boolean {
  return useDocumentVisibility()
}

export function useSystemReducedMotion(): boolean {
  return usePrefersReducedMotion()
}

export function useInViewport(ref: RefObject<Element | null>, enabled: boolean): boolean {
  const [inView, setInView] = useState(true)
  useEffect(() => {
    if (!enabled || !ref.current || typeof IntersectionObserver === 'undefined') {
      setInView(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0]
        if (entry) setInView(entry.isIntersecting)
      },
      { rootMargin: '80px' },
    )
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [enabled, ref])
  return inView
}

export interface UseRackyMotionInput {
  status: RackyStatus
  interaction: RackyInteraction
  animated: boolean
  motionPreference?: RackyMotionPreference
  reaction?: RackyReaction | null
  reactionKey?: string | number
  onReactionComplete?: (reaction: RackyReaction) => void
}

export interface UseRackyMotionResult {
  motion: RackyMotionMode
  activeReaction: RackyReaction | null
  paused: boolean
  svgRef: RefObject<SVGSVGElement | null>
}

export function useRackyMotion(input: UseRackyMotionInput): UseRackyMotionResult {
  const svgRef = useRef<SVGSVGElement | null>(null)
  const systemReducedMotion = useSystemReducedMotion()
  const documentVisible = useDocumentVisible()
  const motion = resolveRackyMotionMode({
    animated: input.animated,
    preference: input.motionPreference,
    systemReducedMotion,
  })
  const motionAllowed = motion === 'full'
  const inView = useInViewport(svgRef, motionAllowed)
  const [activeReaction, setActiveReaction] = useState<RackyReaction | null>(null)
  const activeReactionRef = useRef<RackyReaction | null>(null)
  const lastReaction = useRef<{
    reaction: RackyReaction
    key: string | number | undefined
  } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const completeRef = useRef(input.onReactionComplete)
  completeRef.current = input.onReactionComplete

  const endReaction = useCallback((reaction: RackyReaction) => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    activeReactionRef.current = null
    setActiveReaction(null)
    completeRef.current?.(reaction)
  }, [])

  // Start one-shot reactions only for a new trigger key, never on ordinary rerenders.
  useEffect(() => {
    const next = input.reaction
    const key = input.reactionKey
    if (!next) {
      lastReaction.current = null
      return
    }
    if (lastReaction.current?.reaction === next && lastReaction.current.key === key) return
    lastReaction.current = { reaction: next, key }
    if (!motionAllowed) return
    if (input.status === 'incident' || input.status === 'disconnected') {
      if (RACKY_REACTION_PRIORITY[next] < RACKY_REACTION_PRIORITY.failure) return
    }
    const current = activeReactionRef.current
    if (!shouldAcceptReaction(current, next)) return
    if (timer.current) clearTimeout(timer.current)
    activeReactionRef.current = next
    setActiveReaction(next)
    timer.current = setTimeout(() => endReaction(next), RACKY_REACTION_DURATION_MS[next])
  }, [input.reaction, input.reactionKey, input.status, motionAllowed, endReaction])

  // A critical status interrupts decorative reactions and returns to the persistent state.
  useEffect(() => {
    const current = activeReactionRef.current
    if (!current) return
    if ((input.status === 'incident' || input.status === 'disconnected') && current !== 'failure') {
      if (timer.current) clearTimeout(timer.current)
      timer.current = null
      activeReactionRef.current = null
      setActiveReaction(null)
    }
  }, [input.status])

  useEffect(() => {
    if (motionAllowed) return
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    activeReactionRef.current = null
    setActiveReaction(null)
  }, [motionAllowed])

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current)
      timer.current = null
    }
  }, [])

  // Pointer tracking writes CSS custom properties directly; it never triggers React renders.
  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const resetLook = () => {
      svg.style.setProperty('--rk-look-x', '0px')
      svg.style.setProperty('--rk-look-y', '0px')
      svg.style.setProperty('--rk-head-tilt', '0deg')
    }
    if (!motionAllowed || input.interaction !== 'follow-pointer') {
      resetLook()
      return
    }
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    if (!window.matchMedia('(pointer: fine)').matches) {
      resetLook()
      return
    }
    let frame: number | null = null
    let current = { x: 0, y: 0 }
    let target = { x: 0, y: 0 }
    let idleTimer: ReturnType<typeof setTimeout> | null = null
    const paused = !documentVisible
    const apply = (look: { x: number; y: number }) => {
      const css = pointerCssValues(look)
      svg.style.setProperty('--rk-look-x', css.lookX)
      svg.style.setProperty('--rk-look-y', css.lookY)
      svg.style.setProperty('--rk-head-tilt', css.headTilt)
    }
    const schedule = () => {
      if (frame !== null) return
      frame = requestAnimationFrame(function tick() {
        frame = null
        if (paused) return
        current = {
          x: current.x + (target.x - current.x) * 0.18,
          y: current.y + (target.y - current.y) * 0.18,
        }
        const remaining = Math.abs(target.x - current.x) + Math.abs(target.y - current.y)
        if (remaining < 0.004) {
          current = { ...target }
          apply(current)
          return
        }
        apply(current)
        frame = requestAnimationFrame(tick)
      })
    }
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      const rect = svg.getBoundingClientRect()
      target = computePointerLook(event.clientX, event.clientY, rect)
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        target = { x: 0, y: 0 }
        schedule()
      }, 900)
      schedule()
    }
    const onPointerLeave = () => {
      target = { x: 0, y: 0 }
      schedule()
    }
    const unsubscribe = subscribePointer(onPointerMove, onPointerLeave)
    return () => {
      unsubscribe()
      if (idleTimer) clearTimeout(idleTimer)
      if (frame !== null) cancelAnimationFrame(frame)
      resetLook()
    }
  }, [motionAllowed, input.interaction, documentVisible])

  useEffect(() => {
    const svg = svgRef.current
    if (!svg || motionAllowed || input.interaction !== 'follow-pointer') return
    if (documentVisible) return
    svg.style.setProperty('--rk-look-x', '0px')
    svg.style.setProperty('--rk-look-y', '0px')
    svg.style.setProperty('--rk-head-tilt', '0deg')
  }, [documentVisible, input.interaction, motionAllowed])

  return {
    motion,
    activeReaction,
    paused: !documentVisible || !inView,
    svgRef,
  }
}
