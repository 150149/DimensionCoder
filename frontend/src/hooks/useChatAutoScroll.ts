import {type RefObject, useCallback, useEffect, useLayoutEffect, useRef} from 'react'

export const FOLLOW_SPRING_STIFFNESS = 130
export const FOLLOW_SPRING_DAMPING = 24
export const FOLLOW_SPRING_MASS = 1
export const FOLLOW_SPRING_SUBSTEPS = 4
export const FOLLOW_MAX_FRAME_MS = 32
export const FOLLOW_SETTLE_EPSILON_PX = 0.25
export const SPRING_MAX_LAG_PX = 48
export const FOLLOW_MAX_GLIDE_PX_S = 1800
export const TYPING_TAIL_MS = 300
export const WATCHDOG_INTERVAL_MS = 300
export const WATCHDOG_STALE_MS = 600
export const TRACE_CAP = 60
export const PIN_SETTLE_IDLE_MS = 200
export const PIN_SETTLE_MAX_MS = 800
export const SMALL_GAP_ADVANCE_RATIO = 0.55
export const FREEZE_GAP_MS = 2000

export type StopReason =
    | 'lock-off'
    | 'idle'
    | 'container-detached'
    | 'watchdog-restart'
    | 'unmount'
    | 'explicit'

export interface ScrollTraceFrame {
    floor: number
    top: number
    advance: number
    lag: number
    velocity: number
}

export interface ScrollSnapshot {
    scrollTop: number
    scrollHeight: number
    clientHeight: number
    floor: number
    lag: number
    chain: { active: boolean, framePending: boolean, lastTickAgoMs: number, softResume: boolean, velocity: number }
    enabled: boolean
    userLockOn: boolean
    lastStop: { reason: StopReason, agoMs: number } | null
    thinking: { count: number, textLength: number, offsetHeight: number, contentVisibility: string }
    anchor: string
    wakeAgoMs: number
    wakeReason: string
    typingAgoMs: number
    trace: ScrollTraceFrame[]
}

let snapshotProvider: (() => ScrollSnapshot | null) | null = null

declare global {
    interface Window {
        __dcScrollState?: () => ScrollSnapshot | null
    }
}

if (typeof window !== 'undefined') {
    window.__dcScrollState = () => snapshotProvider?.() ?? null
}

export interface FollowGlideInput {
    readonly lag: number
    readonly velocityPxPerSec?: number
}

export interface FollowGlideStep {
    readonly advancePx: number
    readonly lerpStep: number
    readonly velocityPxPerSec: number
}

export function computeFollowStep(
    dtMs: number,
    input: FollowGlideInput,
): FollowGlideStep {
    if (input.lag <= 0.1 || dtMs <= 0) {
        return {advancePx: 0, lerpStep: 0, velocityPxPerSec: 0}
    }
    let lag = input.lag
    let velocity = Math.max(0, input.velocityPxPerSec ?? 0)
    const elapsedMs = Math.min(FOLLOW_MAX_FRAME_MS, dtMs)
    const slices = Math.max(1, Math.ceil(elapsedMs / FOLLOW_MAX_FRAME_MS))
    const subDt = elapsedMs / 1000 / slices / FOLLOW_SPRING_SUBSTEPS
    for (let slice = 0; slice < slices; slice += 1) {
        for (let substep = 0; substep < FOLLOW_SPRING_SUBSTEPS; substep += 1) {
            const acceleration = (
                FOLLOW_SPRING_STIFFNESS * lag - FOLLOW_SPRING_DAMPING * velocity
            ) / FOLLOW_SPRING_MASS
            velocity = Math.min(FOLLOW_MAX_GLIDE_PX_S, Math.max(0, velocity + acceleration * subDt))
            const advance = velocity * subDt
            if (advance >= lag) return {advancePx: input.lag, lerpStep: 1, velocityPxPerSec: 0}
            lag -= advance
        }
    }
    const advancePx = input.lag - lag
    return {advancePx, lerpStep: advancePx / input.lag, velocityPxPerSec: velocity}
}

export function computeFollowAdvance(
    dtMs: number,
    lag: number,
    velocityPxPerSec: number,
): FollowGlideStep {
    const step = computeFollowStep(dtMs, {lag, velocityPxPerSec})
    if (lag > SPRING_MAX_LAG_PX) return step
    const capped = Math.min(step.advancePx, Math.max(1, lag * SMALL_GAP_ADVANCE_RATIO))
    return capped === step.advancePx ? step : {...step, advancePx: capped, lerpStep: capped / lag}
}

export function useChatAutoScroll(
    containerRef: RefObject<HTMLElement | null>,
    deps: unknown[],
    enabled: boolean,
    setShowJump: (v: boolean) => void,
    opts?: { userLockOn?: boolean },
) {
    const {userLockOn = true} = opts ?? {}
    const enabledRef = useRef(enabled)
    const prevEnabledRef = useRef(enabled)
    const userLockOnRef = useRef(userLockOn)
    userLockOnRef.current = userLockOn
    const chainRef = useRef({
        raf: 0 as number,
        active: false,
        velocity: 0,
        lastTs: null as number | null,
        lastWakeAt: 0,
        lastWakeReason: '',
        ageFloor: -1,
        floorChangeAt: 0,
        softResume: false,
        framePending: false,
        epoch: 0,
        lastTickAt: 0,
        lastStop: null as { reason: StopReason, at: number } | null,
        trace: [] as ScrollTraceFrame[],
    })

    const stopChain = useCallback((reason: StopReason = 'explicit') => {
        const c = chainRef.current
        if (c.raf !== 0) {
            cancelAnimationFrame(c.raf)
            c.raf = 0
        }
        c.lastStop = {reason, at: performance.now()}
        c.active = false
        c.velocity = 0
        c.lastTs = null
        c.lastTickAt = 0
        c.framePending = false
        c.epoch += 1
    }, [])

    const pinSettleRef = useRef({raf: 0, lastH: -1, idleSince: 0, startedAt: 0, epoch: 0})
    const cancelSettlePin = useCallback(() => {
        const s = pinSettleRef.current
        s.epoch += 1
        if (s.raf !== 0) cancelAnimationFrame(s.raf)
        s.raf = 0
        s.lastH = -1
        s.idleSince = 0
        s.startedAt = 0
    }, [])

    const startChain = useCallback(() => {
        const c = chainRef.current
        if (c.active) return
        c.active = true
        c.lastTs = null
        const el0 = containerRef.current
        if (el0) el0.style.overflowAnchor = 'none'
        c.lastTickAt = performance.now()
        const epoch = ++c.epoch
        const tick = (now: number) => {
            if (c.epoch !== epoch) return
            c.raf = 0
            c.framePending = false
            if (!userLockOnRef.current) {
                c.lastStop = {reason: 'lock-off', at: performance.now()}
                c.active = false
                c.velocity = 0
                c.lastTs = null
                c.lastTickAt = 0
                return
            }
            const el = containerRef.current
            if (!el || !el.isConnected) {
                c.lastStop = {reason: 'container-detached', at: performance.now()}
                c.active = false
                return
            }
            if (c.lastTs === null) {
                c.lastTs = now
                c.lastTickAt = now
                c.framePending = true
                c.raf = requestAnimationFrame(tick)
                return
            }
            const rawDelta = Math.max(0, now - c.lastTs)
            if (rawDelta > FREEZE_GAP_MS) c.floorChangeAt = performance.now()
            const dtMs = Math.min(FOLLOW_MAX_FRAME_MS, rawDelta)
            c.lastTs = now
            c.lastTickAt = now
            const floor = Math.max(0, el.scrollHeight - el.clientHeight)
            if (floor !== c.ageFloor) {
                c.ageFloor = floor
                c.floorChangeAt = performance.now()
            }
            const typing = performance.now() - c.floorChangeAt <= TYPING_TAIL_MS
            if (!enabledRef.current && !typing) {
                const lagToFloor = floor - el.scrollTop
                if (lagToFloor > 0 && lagToFloor <= 1) el.scrollTop = floor
                c.lastStop = {reason: 'idle', at: performance.now()}
                c.active = false
                c.velocity = 0
                c.lastTs = null
                c.lastTickAt = 0
                c.softResume = true
                if (el) el.style.overflowAnchor = 'auto'
                return
            }
            const lag = floor - el.scrollTop
            const topBefore = el.scrollTop
            const lagBefore = lag
            const velocityBefore = c.velocity
            if (lag > FOLLOW_SETTLE_EPSILON_PX) {
                const step = computeFollowAdvance(dtMs, lag, c.velocity)
                c.velocity = step.velocityPxPerSec
                const target = Math.min(floor, el.scrollTop + step.advancePx)
                if (Math.abs(el.scrollTop - target) > 0.01) {
                    el.scrollTop = target
                    setShowJump(false)
                }
            } else {
                c.velocity = 0
            }
            c.trace.push({
                floor, top: topBefore, advance: el.scrollTop - topBefore,
                lag: lagBefore, velocity: velocityBefore,
            })
            if (c.trace.length > TRACE_CAP) c.trace.shift()
            c.framePending = true
            c.raf = requestAnimationFrame(tick)
        }
        c.framePending = true
        c.raf = requestAnimationFrame(tick)
    }, [containerRef, setShowJump])

    useLayoutEffect(() => {
        enabledRef.current = enabled
        prevEnabledRef.current = enabled
        const el = containerRef.current
        if (!el) return
        const c = chainRef.current
        if (!userLockOn) {
            cancelSettlePin()
            stopChain('lock-off')
            c.softResume = false
            return
        }
        if (!enabled) {
            return
        }
        if (c.active) {
            setShowJump(false)
            return
        }
        const floor = Math.max(0, el.scrollHeight - el.clientHeight)
        const lag = floor - el.scrollTop
        if (lag > SPRING_MAX_LAG_PX && !c.softResume) {
            el.scrollTop = floor
            setShowJump(false)
            chainRef.current.velocity = 0
        } else {
            setShowJump(false)
        }
        c.softResume = false
        startChain()
    }, [...deps, enabled, userLockOn]) // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => () => {
        cancelSettlePin()
        stopChain('unmount')
    }, [cancelSettlePin, stopChain])

    useEffect(() => {
        if (typeof window === 'undefined') return
        const timer = window.setInterval(() => {
            const c = chainRef.current
            if (!userLockOnRef.current || !c.active) return
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
            const stale = performance.now() - c.lastTickAt > WATCHDOG_STALE_MS
            if (c.framePending && !stale) return
            c.lastStop = {reason: 'watchdog-restart', at: performance.now()}
            c.active = false
            c.raf = 0
            c.lastTs = null
            c.epoch += 1
            startChain()
        }, WATCHDOG_INTERVAL_MS)
        return () => window.clearInterval(timer)
    }, [startChain])

    const wakeScroll = useCallback((reason?: string) => {
        if (!userLockOnRef.current) return
        const c = chainRef.current
        const now = performance.now()
        c.lastWakeAt = now
        c.lastWakeReason = reason ?? ''
        if (!enabledRef.current && now - c.floorChangeAt > TYPING_TAIL_MS) return
        startChain()
    }, [startChain])

    const nudgeFollow = useCallback(() => wakeScroll('reveal'), [wakeScroll])

    useEffect(() => {
        const el = containerRef.current
        if (!el) return
        el.style.overflowAnchor = userLockOn && chainRef.current.active ? 'none' : 'auto'
    }, [containerRef, userLockOn])

    const startSettlePin = useCallback(() => {
        const el = containerRef.current
        if (!el) return
        const s = pinSettleRef.current
        if (s.raf !== 0) cancelAnimationFrame(s.raf)
        s.raf = 0
        s.lastH = el.scrollHeight
        s.idleSince = performance.now()
        s.startedAt = s.idleSince
        const epoch = ++s.epoch
        const tick = () => {
            s.raf = 0
            if (s.epoch !== epoch) return
            const node = containerRef.current
            if (!node || !node.isConnected || !userLockOnRef.current) return
            const now = performance.now()
            const h = node.scrollHeight
            if (h !== s.lastH) {
                s.lastH = h
                s.idleSince = now
                node.scrollTop = Math.max(0, h - node.clientHeight)
                setShowJump(false)
            }
            if (now - s.idleSince >= PIN_SETTLE_IDLE_MS || now - s.startedAt >= PIN_SETTLE_MAX_MS) return
            s.raf = requestAnimationFrame(tick)
        }
        s.raf = requestAnimationFrame(tick)
    }, [containerRef, setShowJump])
    const pinToBottom = useCallback(() => {
        const el = containerRef.current
        if (!el) return
        el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight)
        chainRef.current.velocity = 0
        setShowJump(false)
        startSettlePin()
    }, [containerRef, setShowJump, startSettlePin])

    snapshotProvider = () => {
        const c = chainRef.current
        const el = containerRef.current
        const now = performance.now()
        const scrollTop = el ? el.scrollTop : 0
        const scrollHeight = el ? el.scrollHeight : 0
        const clientHeight = el ? el.clientHeight : 0
        const floor = Math.max(0, scrollHeight - clientHeight)
        let thinking: ScrollSnapshot['thinking'] = {
            count: 0, textLength: 0, offsetHeight: 0, contentVisibility: '',
        }
        if (typeof document !== 'undefined') {
            const nodes = document.querySelectorAll('.ai-thinking-inline')
            if (nodes.length > 0) {
                const last = nodes[nodes.length - 1] as HTMLElement
                thinking = {
                    count: nodes.length,
                    textLength: (last.textContent ?? '').length,
                    offsetHeight: last.offsetHeight,
                    contentVisibility: typeof getComputedStyle === 'function'
                        ? getComputedStyle(last).contentVisibility : '',
                }
            }
        }
        return {
            scrollTop, scrollHeight, clientHeight, floor,
            lag: floor - scrollTop,
            chain: {
                active: c.active,
                framePending: c.framePending,
                lastTickAgoMs: c.lastTickAt > 0 ? Math.max(0, now - c.lastTickAt) : -1,
                softResume: c.softResume,
                velocity: c.velocity,
            },
            enabled: enabledRef.current,
            userLockOn: userLockOnRef.current,
            lastStop: c.lastStop
                ? {reason: c.lastStop.reason, agoMs: Math.max(0, now - c.lastStop.at)}
                : null,
            thinking,
            anchor: el ? (el.style.overflowAnchor || 'auto') : 'auto',
            wakeAgoMs: c.lastWakeAt > 0 ? Math.max(0, now - c.lastWakeAt) : -1,
            wakeReason: c.lastWakeReason,
            typingAgoMs: c.floorChangeAt > 0 ? Math.max(0, now - c.floorChangeAt) : -1,
            trace: c.trace.slice(),
        }
    }

    return {pinToBottom, nudgeFollow, wakeScroll}
}
