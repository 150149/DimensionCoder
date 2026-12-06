import {useCallback, useRef, useState} from 'react'
import type {ConfirmItem, StepLive} from '../api/types'
import type {StoreMsg} from './useMessageStore'
import {countChars, getStreamProgress, primeStreamProgress} from './useSmoothStream'
import {formatInput} from '../components/ToolCard'

export type RevealOwnerKind = 'thinking' | 'text' | 'tool-input'

export interface RevealOwner {
    kind: RevealOwnerKind
    key: string
}

export interface RevealBridge {
    kind: 'text' | 'tool-input'
    key: string
    seq?: number
    streamKey: string
    text: string
    toolName?: string
    input?: unknown
}

interface RevealOwnerOptions {
    streamKeyFor: (kind: RevealOwnerKind, key: string) => string
    getMsg?: (key: string) => StoreMsg | undefined
}

export function useRevealOwner(options: RevealOwnerOptions) {
    const [owner, setOwnerState] = useState<RevealOwner | null>(null)
    const [bridge, setBridgeState] = useState<RevealBridge | null>(null)
    const ownerRef = useRef<RevealOwner | null>(null)
    const bridgeRef = useRef<RevealBridge | null>(null)
    const optsRef = useRef(options)
    optsRef.current = options

    const setOwner = useCallback((o: RevealOwner | null) => {
        ownerRef.current = o
        setOwnerState(o)
    }, [])
    const setBridge = useCallback((b: RevealBridge | null) => {
        bridgeRef.current = b
        setBridgeState(b)
    }, [])

    const noteContent = useCallback((kind: RevealOwnerKind, key: string) => {
        if (bridgeRef.current) {
            setBridge(null)
        }
        const cur = ownerRef.current
        if (cur && cur.kind === kind && cur.key === key) return
        setOwner({kind, key})
    }, [setOwner, setBridge])

    const confirmHit = useCallback((items: ConfirmItem[]) => {
        const o = ownerRef.current
        if (!o || o.kind === 'thinking') return
        if (bridgeRef.current && bridgeRef.current.key === o.key) return
        const wantRole = o.kind === 'text' ? 'assistant' : 'tool'
        const hits = items.filter((it) => it.role === wantRole && (it.entityId ?? null) === o.key)
        if (!hits.length) return
        const hit = hits.reduce((best, it) =>
            ((it.content ?? '').length > (best.content ?? '').length ? it : best), hits[0])
        const {streamKeyFor, getMsg} = optsRef.current
        const streamKey = streamKeyFor(o.kind, o.key)
        let fullText: string
        let liveInput: unknown
        if (o.kind === 'text') {
            fullText = hit.content ?? ''
        } else {
            const live = getMsg?.(o.key)
            liveInput = live?.input ?? hit.input
            fullText = typeof liveInput === 'string' ? liveInput : formatInput(liveInput)
        }
        const progress = getStreamProgress(streamKey)
        if (progress != null && progress < countChars(fullText)) {
            setBridge({
                kind: o.kind,
                key: o.key,
                seq: hit.seq,
                streamKey,
                text: hit.content ?? '',
                toolName: hit.toolName ?? undefined,
                input: o.kind === 'tool-input' ? liveInput : hit.input,
            })
        } else {
            setOwner(null)
        }
    }, [setOwner, setBridge])

    const clearThinkingOwner = useCallback(() => {
        if (ownerRef.current?.kind === 'thinking') setOwner(null)
    }, [setOwner])

    const reset = useCallback(() => {
        setOwner(null)
        setBridge(null)
    }, [setOwner, setBridge])

    const releaseBridge = useCallback(() => {
        setBridge(null)
        setOwner(null)
    }, [setOwner, setBridge])

    const dropHit = useCallback((keys: Array<string | null | undefined>) => {
        const ks = keys.filter((k): k is string => k != null)
        if (!ks.length) return
        if ((ownerRef.current && ks.includes(ownerRef.current.key))
            || (bridgeRef.current && ks.includes(bridgeRef.current.key))) {
            setOwner(null)
            setBridge(null)
        }
    }, [setOwner, setBridge])

    const primeReplay = useCallback((kind: RevealOwnerKind, key: string) => {
        const {streamKeyFor, getMsg} = optsRef.current
        const m = getMsg?.(key)
        if (!m) return
        const fullText = kind === 'tool-input'
            ? (typeof m.input === 'string' ? m.input : formatInput(m.input))
            : m.content
        primeStreamProgress(streamKeyFor(kind, key), countChars(fullText))
    }, [])

    const restoreFromLive = useCallback((l: StepLive | null | undefined) => {
        if (!l || bridgeRef.current) return
        const {streamKeyFor} = optsRef.current
        const tools = l.tools ?? []
        const running = [...tools].reverse().find((t) => t.status !== 'done')
        const rid = l.roundUid ?? 'live'
        if (l.thinking) primeStreamProgress(streamKeyFor('thinking', rid), countChars(l.thinking))
        if (l.text) primeStreamProgress(streamKeyFor('text', rid), countChars(l.text))
        if (running) {
            const inputText = typeof running.input === 'string' ? running.input : formatInput(running.input)
            primeStreamProgress(streamKeyFor('tool-input', running.callId), countChars(inputText))
        }
        if (running) setOwner({kind: 'tool-input', key: running.callId})
        else if (l.text) setOwner({kind: 'text', key: rid})
        else if (l.thinking) setOwner({kind: 'thinking', key: rid})
        else setOwner(null)
    }, [setOwner])

    const isOwner = (kind: RevealOwnerKind, key: string): boolean =>
        owner != null && owner.kind === kind && owner.key === key

    return {owner, bridge, noteContent, confirmHit, clearThinkingOwner, reset, releaseBridge, dropHit, restoreFromLive, primeReplay, isOwner}
}
