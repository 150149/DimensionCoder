import {useCallback, useEffect, useRef, useState} from 'react'

export type StreamSmoothingPreset = 'realtime' | 'balanced' | 'silky'

export interface StreamSmoothingPresetConfig {
    readonly activeInputWindowMs: number
    readonly defaultCps: number
    readonly emaAlpha: number
    readonly flushCps: number
    readonly largeAppendChars: number
    readonly maxActiveCps: number
    readonly maxCps: number
    readonly maxFlushCps: number
    readonly minCps: number
    readonly settleAfterMs: number
    readonly settleDrainMaxMs: number
    readonly settleDrainMinMs: number
    readonly targetBufferMs: number
}

export const PRESET_CONFIG: Record<StreamSmoothingPreset, StreamSmoothingPresetConfig> = {
    balanced: {
        activeInputWindowMs: 220,
        defaultCps: 80,
        emaAlpha: 0.35,
        flushCps: 180,
        largeAppendChars: 120,
        maxActiveCps: 360,
        maxCps: 240,
        maxFlushCps: 480,
        minCps: 24,
        settleAfterMs: 280,
        settleDrainMaxMs: 420,
        settleDrainMinMs: 120,
        targetBufferMs: 40,
    },
    realtime: {
        activeInputWindowMs: 140,
        defaultCps: 120,
        emaAlpha: 0.45,
        flushCps: 240,
        largeAppendChars: 180,
        maxActiveCps: 480,
        maxCps: 320,
        maxFlushCps: 640,
        minCps: 32,
        settleAfterMs: 200,
        settleDrainMaxMs: 280,
        settleDrainMinMs: 100,
        targetBufferMs: 24,
    },
    silky: {
        activeInputWindowMs: 280,
        defaultCps: 64,
        emaAlpha: 0.28,
        flushCps: 140,
        largeAppendChars: 100,
        maxActiveCps: 280,
        maxCps: 180,
        maxFlushCps: 400,
        minCps: 20,
        settleAfterMs: 360,
        settleDrainMaxMs: 520,
        settleDrainMinMs: 160,
        targetBufferMs: 56,
    },
}

export const QUEUE_BASE_SPEED_CPS = 90
export const QUEUE_ACCEL_EXPONENT = 1.25
export const QUEUE_PRESSURE_FACTOR = 0.85
export const QUEUE_MAX_SPEED_CPS = 600
export const LIVE_LAG_CHAR_CEILING = 32

export const REVEAL_MAX_CHARS_PER_FRAME = 24
export const REVEAL_MAX_CPS = 1440
export const REVEAL_MAX_GROWTH_MS = 32
export const QUEUE_BASE_SEED_FACTOR = 0.5
export const QUEUE_BASE_SEED_CAP = 300
export const LIVE_CPS_CEILING = 900
export const LIVE_CATCHUP_GAIN = 3

export const clamp = (value: number, min: number, max: number): number => {
    return Math.min(max, Math.max(min, value))
}

export const countChars = (text: string): number => {
    let count = 0
    for (const char of text) {
        void char
        count += 1
    }
    return count
}

export interface AdaptiveQueueStep {
    readonly revealChars: number
    readonly debt: number
    readonly speedCps: number
}

export function computeAdaptiveQueueStep(
    backlog: number,
    dtMs: number,
    debt: number,
    baseCps: number = QUEUE_BASE_SPEED_CPS,
): AdaptiveQueueStep {
    if (backlog <= 0 || dtMs <= 0) return {revealChars: 0, debt: 0, speedCps: 0}
    const speedCps = Math.min(
        QUEUE_MAX_SPEED_CPS,
        baseCps + Math.pow(backlog, QUEUE_ACCEL_EXPONENT) * QUEUE_PRESSURE_FACTOR,
    )
    const accumulated = Math.max(0, debt) + speedCps * (dtMs / 1000)
    const revealChars = Math.min(backlog, Math.floor(accumulated))
    return {revealChars, debt: revealChars >= backlog ? 0 : accumulated - revealChars, speedCps}
}

export const BACKLOG_CHAR_CEILING = 300
export const BACKLOG_SECOND_CEILING = 2

export interface SettleDrainInput {
    readonly backlog: number
    readonly inputActive: boolean
    readonly settling: boolean
}

export function computeSettleDrain(config: StreamSmoothingPresetConfig, input: SettleDrainInput): number {
    if (input.inputActive || !input.settling) return 0
    const overflow = Math.max(0, input.backlog - BACKLOG_CHAR_CEILING)
    const overflowCps = (overflow * 1000) / BACKLOG_SECOND_CEILING
    const drainTargetMs = clamp(input.backlog * 8, config.settleDrainMinMs, config.settleDrainMaxMs)
    const settleCps = (input.backlog * 1000) / drainTargetMs
    return clamp(Math.max(settleCps, overflowCps), config.flushCps, config.maxFlushCps)
}

export const DRAIN_CPS_CEILING = 1200

export function computeCompletionDrain(
    config: StreamSmoothingPresetConfig,
    backlog: number,
    initialCps = 0,
): number {
    if (backlog <= 0) return 0
    const drainTargetMs = clamp(backlog * 8, config.settleDrainMinMs, config.settleDrainMaxMs)
    const deadlineSeconds = drainTargetMs / 1000
    const rampAreaSeconds = SETTLE_RAMP_TAU_S * (1 - Math.exp(
        -deadlineSeconds / SETTLE_RAMP_TAU_S,
    ))
    const deadlineCps = (
        backlog - Math.max(0, initialCps) * rampAreaSeconds
    ) / Math.max(0.001, deadlineSeconds - rampAreaSeconds)
    return clamp(
        Math.max(
            deadlineCps,
            computeSettleDrain(config, {backlog, inputActive: false, settling: true}),
        ),
        0,
        DRAIN_CPS_CEILING,
    )
}

export const SETTLE_DRAIN_MULTIPLIER = 1.8
export const SETTLE_RAMP_TAU_S = 0.09

export interface RevealStepInput {
    readonly backlog: number
    readonly chunkSizeEma: number
    readonly arrivalCpsEma: number
    readonly emaCps: number
    readonly inputActive: boolean
    readonly settling: boolean
}

export interface RevealStepResult {
    readonly revealChars: number
    readonly targetLagChars: number
    readonly speedCps: number
}

export function computeRevealStep(config: StreamSmoothingPresetConfig, input: RevealStepInput, dtSeconds: number): RevealStepResult {
    const trackedCps = Math.max(input.emaCps, input.arrivalCpsEma)
    const baseCps = clamp(trackedCps, config.minCps, LIVE_CPS_CEILING)
    const targetLagChars = input.inputActive
        ? Math.max(2, Math.round((baseCps * config.targetBufferMs) / 1000))
        : 0

    let currentCps: number
    if (input.inputActive) {
        const catchup = input.backlog * LIVE_CATCHUP_GAIN
        currentCps = clamp(baseCps * 1.08 + catchup, config.minCps, LIVE_CPS_CEILING)
    } else if (input.settling) {
        currentCps = computeSettleDrain(config, input)
    } else {
        const idleFlushCps = Math.max(config.flushCps, baseCps * 1.8, input.arrivalCpsEma * 0.8)
        currentCps = clamp(idleFlushCps, config.flushCps, config.maxFlushCps)
    }

    const minRevealChars = input.inputActive ? 1 : 2
    return {
        revealChars: Math.max(minRevealChars, Math.round(currentCps * dtSeconds)),
        targetLagChars,
        speedCps: currentCps,
    }
}

export interface UseSmoothStreamOptions {
    enabled?: boolean
    inputComplete?: boolean
    preset?: StreamSmoothingPreset
    streamKey?: string
    resume?: boolean
    onDrained?: () => void
}

const streamProgress = new Map<string, number>()

export function getStreamProgress(streamKey: string): number | undefined {
    return streamProgress.get(streamKey)
}

export function primeStreamProgress(streamKey: string, charCount: number): void {
    streamProgress.set(streamKey, Math.max(streamProgress.get(streamKey) ?? 0, charCount))
}

export function useSmoothStreamContent(
    content: string,
    {
        enabled = true,
        inputComplete = false,
        preset = 'silky',
        streamKey,
        resume = false,
        onDrained,
    }: UseSmoothStreamOptions = {},
): string {
    const config = PRESET_CONFIG[preset]
    const seedCps = config.defaultCps
    const alreadyRevealed = streamKey != null && streamProgress.has(streamKey)
    const resumeCount = resume && streamKey != null ? streamProgress.get(streamKey) : undefined
    const initialContent = !enabled
        ? content
        : resumeCount != null
            ? [...content].slice(0, Math.min(resumeCount, countChars(content))).join('')
            : alreadyRevealed ? content : ''
    const [displayedContent, setDisplayedContent] = useState(initialContent)

    const displayedContentRef = useRef(initialContent)
    const displayedCountRef = useRef(countChars(initialContent))
    const targetContentRef = useRef(enabled ? content : initialContent)
    const targetCharsRef = useRef<string[]>([...(enabled ? content : initialContent)])
    const targetCountRef = useRef(countChars(enabled ? content : initialContent))

    const emaCpsRef = useRef(seedCps)
    const lastInputTsRef = useRef(0)
    const lastInputCountRef = useRef(countChars(initialContent))
    const chunkSizeEmaRef = useRef(1)
    const arrivalCpsEmaRef = useRef(seedCps)

    const rafRef = useRef<number | null>(null)
    const lastFrameTsRef = useRef<number | null>(null)
    const queueDebtRef = useRef(0)
    const settleCpsRef = useRef<number | null>(null)
    const lastDrainCpsRef = useRef(0)
    const inputCompleteRef = useRef(inputComplete)
    inputCompleteRef.current = inputComplete
    const streamKeyRef = useRef(streamKey)
    streamKeyRef.current = streamKey
    const recordProgress = useCallback(() => {
        if (streamKeyRef.current != null) {
            streamProgress.set(streamKeyRef.current, displayedCountRef.current)
        }
    }, [])
    const onDrainedRef = useRef(onDrained)
    onDrainedRef.current = onDrained
    const drainedFiredRef = useRef(false)

    const stopFrameLoop = useCallback(() => {
        if (rafRef.current !== null) {
            cancelAnimationFrame(rafRef.current)
            rafRef.current = null
        }
        lastFrameTsRef.current = null
    }, [])

    const syncImmediate = useCallback((nextContent: string) => {
        stopFrameLoop()
        const chars = [...nextContent]
        const now = performance.now()
        targetContentRef.current = nextContent
        targetCharsRef.current = chars
        targetCountRef.current = chars.length
        displayedContentRef.current = nextContent
        displayedCountRef.current = chars.length
        queueDebtRef.current = 0
        settleCpsRef.current = null
        lastDrainCpsRef.current = 0
        drainedFiredRef.current = false
        setDisplayedContent(nextContent)
        emaCpsRef.current = seedCps
        chunkSizeEmaRef.current = 1
        arrivalCpsEmaRef.current = seedCps
        lastInputTsRef.current = now
        lastInputCountRef.current = chars.length
        recordProgress()
    }, [seedCps, stopFrameLoop, recordProgress])

    const startFrameLoop = useCallback(() => {
        if (rafRef.current !== null) return

        const tick = (now: number) => {
            const targetCount = targetCountRef.current
            const displayedCount = displayedCountRef.current
            const backlog = targetCount - displayedCount

            if (backlog <= 0) {
                queueDebtRef.current = 0
                settleCpsRef.current = null
                stopFrameLoop()
                return
            }

            if (lastFrameTsRef.current === null) {
                lastFrameTsRef.current = now
                rafRef.current = requestAnimationFrame(tick)
                return
            }

            const frameIntervalMs = Math.max(0, now - lastFrameTsRef.current)
            const dtSeconds = Math.max(0.001, Math.min(frameIntervalMs / 1000, 0.12))
            const growthMs = Math.max(1, Math.min(frameIntervalMs, REVEAL_MAX_GROWTH_MS))
            const growthSeconds = growthMs / 1000
            lastFrameTsRef.current = now

            const frameCap = Math.min(
                REVEAL_MAX_CHARS_PER_FRAME,
                Math.max(1, Math.round(REVEAL_MAX_CPS * dtSeconds)),
            )

            const producerComplete = inputCompleteRef.current
            const idleMs = now - lastInputTsRef.current
            const inputActive = !producerComplete && idleMs <= config.activeInputWindowMs
            const settling = producerComplete || (!inputActive && idleMs >= config.settleAfterMs)

            let revealChars: number
            let nextQueueDebt = 0
            if (producerComplete) {
                const previousCps = lastDrainCpsRef.current > 0
                    ? lastDrainCpsRef.current
                    : Math.max(config.minCps, emaCpsRef.current)
                const drainTargetCps = settleCpsRef.current
                    ?? computeCompletionDrain(config, backlog, previousCps)
                settleCpsRef.current = drainTargetCps
                const rampedCps = previousCps
                    + (drainTargetCps - previousCps) * (1 - Math.exp(-dtSeconds / SETTLE_RAMP_TAU_S))
                const settleCps = Math.min(drainTargetCps, Math.max(previousCps, rampedCps))
                lastDrainCpsRef.current = Math.min(drainTargetCps, rampedCps)
                const accumulated = Math.max(0, queueDebtRef.current) + settleCps * growthSeconds
                revealChars = Math.min(backlog, Math.floor(accumulated), frameCap)
                nextQueueDebt = revealChars >= backlog ? 0 : Math.min(accumulated - revealChars, 1)
                if (revealChars >= backlog) lastDrainCpsRef.current = 0
            } else if (inputActive) {
                const trackedCps = Math.max(emaCpsRef.current, arrivalCpsEmaRef.current)
                const baseCps = Math.max(
                    QUEUE_BASE_SPEED_CPS,
                    Math.min(trackedCps * QUEUE_BASE_SEED_FACTOR, QUEUE_BASE_SEED_CAP),
                )
                const step = computeAdaptiveQueueStep(backlog, growthMs, queueDebtRef.current, baseCps)
                revealChars = Math.min(step.revealChars, frameCap)
                nextQueueDebt = step.debt
            } else {
                const step = computeRevealStep(config, {
                    backlog,
                    chunkSizeEma: chunkSizeEmaRef.current,
                    arrivalCpsEma: arrivalCpsEmaRef.current,
                    emaCps: emaCpsRef.current,
                    inputActive: false,
                    settling,
                }, growthSeconds)
                const accumulated = Math.max(0, queueDebtRef.current) + step.speedCps * growthSeconds
                revealChars = Math.min(backlog, Math.floor(accumulated), frameCap)
                nextQueueDebt = revealChars >= backlog ? 0 : Math.min(accumulated - revealChars, 1)
            }

            queueDebtRef.current = nextQueueDebt

            if (revealChars <= 0) {
                rafRef.current = requestAnimationFrame(tick)
                return
            }

            const nextCount = displayedCount + revealChars
            const segment = targetCharsRef.current.slice(displayedCount, nextCount).join('')
            if (segment) {
                const nextDisplayed = displayedContentRef.current + segment
                displayedContentRef.current = nextDisplayed
                displayedCountRef.current = nextCount
                setDisplayedContent(nextDisplayed)
            } else {
                displayedContentRef.current = targetContentRef.current
                displayedCountRef.current = targetCount
                setDisplayedContent(targetContentRef.current)
            }
            recordProgress()

            rafRef.current = requestAnimationFrame(tick)
        }

        rafRef.current = requestAnimationFrame(tick)
    }, [config, stopFrameLoop, recordProgress])

    useEffect(() => {
        if (enabled && targetCountRef.current > displayedCountRef.current) startFrameLoop()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    useEffect(() => {
        if (streamKey != null && enabled) {
            recordProgress()
        }
    }, [streamKey, enabled, recordProgress])

    useEffect(() => {
        if (inputComplete && !drainedFiredRef.current
            && displayedContent === targetContentRef.current) {
            drainedFiredRef.current = true
            onDrainedRef.current?.()
        }
    }, [inputComplete, displayedContent])

    useEffect(() => {
        if (!enabled) {
            syncImmediate(content)
            return
        }

        const prevTargetContent = targetContentRef.current
        if (content === prevTargetContent) return

        const now = performance.now()
        const appendOnly = content.startsWith(prevTargetContent)

        if (!appendOnly) {
            syncImmediate(content)
            return
        }

        const appended = content.slice(prevTargetContent.length)
        const appendedChars = [...appended]
        const appendedCount = appendedChars.length

        targetContentRef.current = content
        targetCharsRef.current = targetCharsRef.current.concat(appendedChars)
        targetCountRef.current += appendedCount
        settleCpsRef.current = null

        if (streamKey != null) {
            const primed = streamProgress.get(streamKey)
            if (primed != null && primed >= targetCountRef.current) {
                syncImmediate(content)
                return
            }
        }

        const hadSample = lastInputTsRef.current > 0
        const deltaChars = targetCountRef.current - lastInputCountRef.current
        const deltaMs = Math.max(1, now - lastInputTsRef.current)

        if (hadSample && deltaChars > 0) {
            const instantCps = (deltaChars * 1000) / deltaMs
            const normalizedInstantCps = clamp(instantCps, config.minCps, config.maxFlushCps * 3)
            const chunkEmaAlpha = 0.45
            chunkSizeEmaRef.current = chunkSizeEmaRef.current * (1 - chunkEmaAlpha) + appendedCount * chunkEmaAlpha
            arrivalCpsEmaRef.current = arrivalCpsEmaRef.current * (1 - chunkEmaAlpha) + normalizedInstantCps * chunkEmaAlpha
            emaCpsRef.current = emaCpsRef.current * (1 - config.emaAlpha) + normalizedInstantCps * config.emaAlpha
        }

        lastInputTsRef.current = now
        lastInputCountRef.current = targetCountRef.current

        startFrameLoop()
    }, [content, enabled, config, startFrameLoop, syncImmediate, streamKey])

    useEffect(() => () => stopFrameLoop(), [stopFrameLoop])

    return displayedContent
}
