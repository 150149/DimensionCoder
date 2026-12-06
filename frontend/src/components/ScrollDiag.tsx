import {useEffect, useState} from 'react'
import type {ScrollSnapshot, ScrollTraceFrame} from '../hooks/useChatAutoScroll'

const POLL_MS = 250
const STEP_MIN_PX = 8
const STEP_MAX_PX = 48
const SETTLED_LAG_PX = 1
const FAST_MAX_FRAMES = 3
const BLOCKED_MIN_FRAMES = 3
const RELAYOUT_LOOKBACK = 3

interface StepInfo {
    jump: number
    v0: number
    frames: number
    settled: boolean
    frames9: ScrollTraceFrame[]
}

function collectUpSteps(trace: ScrollTraceFrame[]): StepInfo[] {
    if (trace.length < 3) return []
    const downs: number[] = []
    for (let i = 1; i < trace.length; i += 1) {
        if (trace[i - 1].floor - trace[i].floor >= STEP_MIN_PX) downs.push(i)
    }
    const steps: StepInfo[] = []
    for (let i = 1; i < trace.length; i += 1) {
        const jump = trace[i].floor - trace[i - 1].floor
        if (jump < STEP_MIN_PX || jump > STEP_MAX_PX) continue
        if (downs.some((d) => d <= i && d > i - 1 - RELAYOUT_LOOKBACK)) continue
        let frames = 0
        let settled = false
        for (let j = i; j < trace.length; j += 1) {
            frames += 1
            if (trace[j].lag - trace[j].advance <= SETTLED_LAG_PX) {
                settled = true
                break
            }
        }
        steps.push({
            jump, v0: trace[i].velocity, frames, settled,
            frames9: trace.slice(i, i + 9),
        })
    }
    return steps
}

function fmtState(s: ScrollSnapshot): string {
    const wake = s.wakeAgoMs < 0 ? '-' : `${Math.round(s.wakeAgoMs)}ms(${s.wakeReason || '-'})`
    return `en=${s.enabled ? '开' : '关'}·事件${wake}·距页面长高${s.typingAgoMs < 0 ? '-' : Math.round(s.typingAgoMs) + 'ms'}`
}

function fmtTrace(frames: ScrollTraceFrame[]): string {
    return frames
        .slice(0, 8)
        .map((f) => (f.advance >= 10 ? f.advance.toFixed(0) : f.advance.toFixed(1)))
        .join('/')
}

function fmtFollow(s: ScrollSnapshot): string {
    const on = s.enabled ? '运行中' : (s.typingAgoMs >= 0 && s.typingAgoMs <= 300 ? '打字尾段' : '已结束')
    return `跟随源=${on}`
}

function buildHud(s: ScrollSnapshot): { text: string, alarm: boolean } | null {
    const trace = s.trace
    const recentGrow = trace.length >= 2
        && trace.slice(-10).some((f, i, arr) => i > 0 && f.floor - arr[i - 1].floor > 1)
    const streaming = s.thinking.count > 0 || recentGrow

    if (!s.chain.active) {
        if (recentGrow && s.lag > 1) {
            return {
                text: `链已停·原因=${s.lastStop?.reason ?? '?'}·距底${Math.round(s.lag)}px·锁=${s.userLockOn ? '开' : '关'}·锚=${s.anchor}`,
                alarm: true,
            }
        }
        return {
            text: `停止·锚=${s.anchor}·距底${Math.round(s.lag)}px·原因=${s.lastStop?.reason ?? '-'}·${fmtState(s)}`,
            alarm: false,
        }
    }
    if (!streaming) {
        return {
            text: `链活着(无增长)·锚=${s.anchor}·${fmtFollow(s)}`
                + `·帧在排=${s.chain.framePending ? '是' : '否'}·${fmtState(s)}`,
            alarm: false,
        }
    }

    const steps = collectUpSteps(trace)
    const settledSteps = steps.filter((x) => x.settled)
    const worst = settledSteps.slice().sort((a, b) => a.frames - b.frames)[0]
    const blocked = steps.find((x) => !x.settled
        && x.frames9.filter((f) => f.advance < 0.05).length >= BLOCKED_MIN_FRAMES)

    const base = `距底${Math.round(s.lag)}px·速度${Math.round(s.chain.velocity)}·近1s阶跃${steps.length}次`
    if (blocked) {
        return {text: `写入被拦·+${Math.round(blocked.jump)}px·${blocked.frames}帧无推进·${base}`, alarm: true}
    }
    if (worst && worst.frames <= FAST_MAX_FRAMES) {
        return {
            text: `真瞬跳·+${Math.round(worst.jump)}px·起步${Math.round(worst.v0)}·${worst.frames}帧到位·轨迹${fmtTrace(worst.frames9)}`,
            alarm: true,
        }
    }
    const worstText = worst ? `·最差${worst.frames}帧+${Math.round(worst.jump)}px[${fmtTrace(worst.frames9)}]` : ''
    return {text: `跟随中·${base}${worstText}·锚=${s.anchor}·${fmtState(s)}`, alarm: false}
}

export default function ScrollDiag() {
    const [hud, setHud] = useState<{ text: string, alarm: boolean } | null>(null)

    useEffect(() => {
        if (typeof window === 'undefined') return
        if (!new URLSearchParams(window.location.search).has('debug')) return
        const timer = window.setInterval(() => {
            const s = window.__dcScrollState?.()
            setHud(s ? buildHud(s) : null)
        }, POLL_MS)
        return () => window.clearInterval(timer)
    }, [])

    if (hud == null) return null
    return <div className={`scroll-diag${hud.alarm ? '' : ' neutral'}`} role="status">{hud.text}</div>
}
