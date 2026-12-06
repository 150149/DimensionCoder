import {Fragment, useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {useNavigate} from 'react-router-dom'
import {Markdown} from '../components/Markdown'
import {api} from '../api/client'
import type {LlmErrorEvent, Message, StepStats} from '../api/types'
import ChatMessage from '../components/ChatMessage'
import ConfirmDialog from '../components/ConfirmDialog'
import ToastShell from '../components/motion/ToastShell'
import InterveneBar from '../components/InterveneBar'
import ToolCard from '../components/ToolCard'
import {ContextMeter, TokenDetails, TokenMetrics} from '../components/TokenUsageBar'
import {Icon} from '../components/icons'
import {useMessageStore} from '../hooks/useMessageStore'
import {useRevealOwner} from '../hooks/useRevealOwner'
import {useConfirmedViews} from '../hooks/useConfirmedViews'
import {useToolExpanded} from '../hooks/useToolExpanded'
import {useStepStream} from '../hooks/useStepStream'
import {useStepMetrics} from '../hooks/useStepMetrics'
import {useChatAutoScroll} from '../hooks/useChatAutoScroll'
import ScrollDiag from '../components/ScrollDiag'
import {useChatWindow} from '../hooks/useChatWindow'
import SmoothText from '../components/SmoothText'
import {compressResultText} from '../utils/compressResult'

interface MonitorDetailProps {
    taskId: string
    stepId: string
}

function decisionOf(m: Message): { action: string; reasoning: string } | null {
  const toolName = m.toolName ?? m.tool_name ?? ''
  if (toolName !== 'dcflow_adjust_flow') return null
  let input: unknown = m.input
  if (typeof input === 'string') {
    try {
      input = JSON.parse(input)
    } catch {
      return null
    }
  }
  if (input == null || typeof input !== 'object') return null
  const obj = input as Record<string, unknown>
  const action = typeof obj.action === 'string' ? obj.action : ''
  if (!action || action === 'no_change') return null
  const reasoning = typeof obj.reasoning === 'string' ? obj.reasoning : ''
  return {action, reasoning}
}

function canonicalMonitorStepId(stepId: string): string {
  return stepId
}

export default function MonitorDetail({taskId, stepId}: MonitorDetailProps) {
    const navigate = useNavigate()
    const instId = canonicalMonitorStepId(stepId)
    useEffect(() => {
        if (instId !== stepId) {
            navigate(`/task/${taskId}/monitor/${instId}`, {replace: true})
        }
    }, [taskId, stepId, instId, navigate])
    const [messages, setMessages] = useState<Message[]>([])
    const [prepInfo, setPrepInfo] = useState<{ system_prompt: string; step_context: string } | null>(null)
    const [llmError, setLlmError] = useState<LlmErrorEvent | null>(null)
    const [streaming, setStreaming] = useState(false)
    const [toast, setToast] = useState('')
    const [taskStatus, setTaskStatus] = useState('')
    const [initialLoading, setInitialLoading] = useState(true)
    const [taskPauseLevel, setTaskPauseLevel] = useState('')
    const [monitorSaved, setMonitorSaved] = useState(false)
    const [instStatus, setInstStatus] = useState('')
    const [retryProgress, setRetryProgress] = useState<{ count: number, total: number } | null>(null)
    const [expandedTools, setExpandedTools] = useState<Set<string>>(() => new Set())
    const {
        metrics, metricRequestRef, roundCompRef, sampleFirstChunk, accrueRoundComp,
        resetStep, endRound, settleRound, mergeBackend, resetAll, noteActivity,
    } = useStepMetrics()
    const [busy, setBusy] = useState(false)
    const [rebuildOpen, setRebuildOpen] = useState(false)
    const [rebuildPending, setRebuildPending] = useState('')
    const store = useMessageStore()
    const storeRef = useRef(store)
    storeRef.current = store

    const reveal = useRevealOwner({
        streamKeyFor: (kind, key) => kind === 'text'
            ? `${taskId}/${instId}/text`
            : `tool-input/${key}`,
        getMsg: (key) => storeRef.current.messages.find((m) => m.state === 'pending' && (m.entityId ?? m.key) === key),
    })
    const {
        noteContent: noteReveal, confirmHit: revealConfirmHit, clearThinkingOwner,
        reset: resetReveal, releaseBridge, dropHit: revealDropHit, primeReplay
    } = reveal

    useEffect(() => {
        let alive = true
        api
            .getStep(taskId, instId)
            .then((d) => {
                if (alive && d?.prep) {
                    setPrepInfo({system_prompt: d.prep.system_prompt || '', step_context: d.prep.step_context || ''})
                }
            })
            .catch(() => {
            })
        return () => {
            alive = false
        }
    }, [taskId, instId])

  const [contextWindow, setContextWindow] = useState(400000)
  const [lightPrices, setLightPrices] = useState({in: 0, cached: 0, out: 0})
  const [powerPrices, setPowerPrices] = useState({in: 0, cached: 0, out: 0})
  useEffect(() => {
    let alive = true
    api
        .getConfig()
        .then((cfg) => {
            if (alive) {
                setContextWindow(cfg.contextWindow ?? 400000)
                setLightPrices({in: cfg.lightInputPrice ?? 0, cached: cfg.lightCachedPrice ?? 0, out: cfg.lightOutputPrice ?? 0})
                setPowerPrices({in: cfg.powerInputPrice ?? 0, cached: cfg.powerCachedPrice ?? 0, out: cfg.powerOutputPrice ?? 0})
            }
        })
        .catch(() => {
        })
      return () => {
          alive = false
      }
  }, [])

    const [stepTokens, setStepTokens] = useState<{ prompt: number; cached: number; completion: number } | null>(null)
    const [monitorStats, setMonitorStats] = useState<Record<string, StepStats>>({})

    const allMsgs = store.messages
    const confirmedMsgs = useConfirmedViews(allMsgs)
    const pendingMsgs = useMemo(() => allMsgs.filter((m) => m.state === 'pending'), [allMsgs])
    const liveCards = pendingMsgs.filter((m) => m.kind === 'tool')
    const sentBubbles = useMemo(() => pendingMsgs.filter((m) => m.role === 'user'), [pendingMsgs])
    const toggleTool = useCallback((callId: string) => {
        setExpandedTools((prev) => {
            const next = new Set(prev)
            if (next.has(callId)) next.delete(callId)
            else next.add(callId)
            return next
        })
    }, [])
    const {set: toolExpanded, sig: toolExpandedSig} = useToolExpanded(allMsgs, expandedTools)
    const confirmedTailSig = useMemo(() => {
        const m = confirmedMsgs[confirmedMsgs.length - 1]
        if (!m) return ''
        return `${m.seq ?? 'x'}:${(m.content?.length ?? 0) + (m.output?.length ?? 0)
        + (typeof m.input === 'string' ? m.input.length : 0)}`
    }, [confirmedMsgs])
    const thinkingPending = [...pendingMsgs].reverse().find((m) => m.kind === 'thinking')
    const thinkingText = thinkingPending?.content ?? ''
    const textPending = [...pendingMsgs].reverse().find((m) => m.kind === 'text')
    const streamText = textPending?.content ?? ''
    const contentRef = useRef<HTMLDivElement>(null)
    const [autoScrollOn, setAutoScrollOn] = useState(true)
    const [toolRoundActive, setToolRoundActive] = useState(false)
    const monitorRunning = streaming || instStatus === 'active'
    const [msgTruncated, setMsgTruncated] = useState(false)
    const [msgTotal, setMsgTotal] = useState<number | null>(null)
    const [loadingMore, setLoadingMore] = useState(false)
    const loadEarlier = useCallback(() => {
        if (loadingMore) return
        const oldest = storeRef.current.messages.find((m) => m.seq != null)?.seq
        if (oldest == null) return
        setLoadingMore(true)
        api.getStepMessages(taskId, instId, {limit: 200, beforeSeq: oldest})
            .then((d) => {
                storeRef.current.prependPage((d.messages ?? []) as unknown[])
                if (d.truncated != null) setMsgTruncated(!!d.truncated)
                if (d.total != null) setMsgTotal(d.total)
            })
            .finally(() => setLoadingMore(false))
    }, [taskId, instId, loadingMore])
    const restMsgs = confirmedMsgs.filter((m) => m.role !== 'system'
        && !(m.role === 'assistant' && !(m.content ?? '').trim())
        && !(reveal.bridge?.seq != null && m.seq === reveal.bridge.seq))
    const {from, atHead, expand, showJump, setShowJump, jumpToBottom} = useChatWindow({
        scrollRef: contentRef,
        count: restMsgs.length,
        oldestKey: restMsgs[0]?.seq,
        newestKey: restMsgs[restMsgs.length - 1]?.seq,
        resetKey: instId,
        truncated: msgTruncated,
        onReachTop: msgTruncated ? loadEarlier : undefined,
    })
    const autoScroll = useChatAutoScroll(
        contentRef,
        [
            allMsgs,
            confirmedTailSig,
            toolExpandedSig,
        ],
        autoScrollOn && (monitorRunning || toolRoundActive),
        setShowJump,
        {userLockOn: autoScrollOn},
    )
    const {pinToBottom, nudgeFollow, wakeScroll} = autoScroll
    const prevFromRef = useRef(0)
    useEffect(() => store.subscribe(() => wakeScroll('store')), [store.subscribe, wakeScroll])
    useEffect(() => {
        if (prevFromRef.current === from) return
        prevFromRef.current = from
        wakeScroll('window')
    }, [from, wakeScroll])
    const initialScrolledRef = useRef(false)
    useEffect(() => {
        if (!initialLoading && !initialScrolledRef.current) {
            initialScrolledRef.current = true
            pinToBottom()
        }
    }, [initialLoading, pinToBottom])


    const loadConv = useCallback((): Promise<Message[] | null> => {
        return Promise.all([
            api.getMonitorConversations(taskId).catch(() => null),
            api.getTask(taskId).catch(() => null),
            api.getStepMessages(taskId, instId, {limit: 200}).catch(() => null),
        ]).then(([mdata, task, live]) => {
            if (task) {
                setTaskStatus(task.task.status)
                setTaskPauseLevel(task.task.pause_level ?? '')
            }
            const instLive = mdata?.monitor_steps?.[instId] ?? ''
            setInstStatus(instLive)
            if (instLive && instLive !== 'active') {
                setStreaming(false)
                setToolRoundActive(false)
            }
            setMonitorSaved(instLive === 'completed')
            if (live) {
                storeRef.current.loadPage((live.messages ?? []) as unknown[], true)
                if (live.truncated != null) setMsgTruncated(!!live.truncated)
                if (live.total != null) setMsgTotal(live.total)
            }
            const st = mdata?.step_tokens?.[instId]
            setStepTokens(
                st
                    ? {prompt: st.token_prompt ?? 0, cached: st.token_cached ?? 0, completion: st.token_completion ?? 0}
                    : null,
            )
            setMonitorStats(mdata?.step_stats ?? {})
            mergeBackend(mdata?.step_stats?.[instId])
            setInitialLoading(false)
            return live ? (live.messages ?? []) : null
        })
    }, [taskId, instId])



    const mountedInstRef = useRef<string | null>(null)
    useEffect(() => {
        const first = mountedInstRef.current === null
        mountedInstRef.current = instId
        setStreaming(false)
        setToolRoundActive(false)
        store.clearPending()
        store.reset()
        setLlmError(null)
        setInstStatus('')
        setMonitorSaved(false)
        setInitialLoading(true)
        setMsgTruncated(false)
        setMsgTotal(null)
        setRetryProgress(null)
        resetReveal()
        initialScrolledRef.current = false
        resetAll()
        loadConv()
    }, [instId, loadConv])

    const matchStep = useCallback(
        (eventStepId: string): boolean => eventStepId === instId,
        [instId],
    )

    useStepStream(
        taskId,
        instId,
        {
            onChunk: (e) => {
                noteActivity()
                sampleFirstChunk()
                accrueRoundComp(e.chunk.length)
                store.upsertPending({entityId: e.entityId ?? 'live-text', role: 'assistant', kind: 'text', append: e.chunk})
                noteReveal('text', e.entityId ?? 'live-text')
                if (e.replay) primeReplay('text', e.entityId ?? 'live-text')
            },
            onThinkingChunk: (e) => {
                noteActivity()
                sampleFirstChunk()
                accrueRoundComp(e.chunk.length)
                store.upsertPending({entityId: e.entityId ?? 'live-thinking', role: 'assistant', kind: 'thinking', append: e.chunk})
                noteReveal('thinking', e.entityId ?? 'live-thinking')
                if (e.replay) primeReplay('thinking', e.entityId ?? 'live-thinking')
            },
            onStreamEnd: () => {
                setStreaming(false)
                setToolRoundActive(false)
                endRound(Date.now())
                void loadConv()
                setTimeout(() => {
                    void loadConv()
                }, 1500)
            },
            onToolStart: (e) => {
                noteActivity()
                storeRef.current.clearPending('thinking')
                clearThinkingOwner()
                storeRef.current.upsertPending({
                    entityId: e.entityId ?? e.callId,
                    role: 'tool',
                    kind: 'tool',
                    toolName: e.toolName,
                    input: e.input,
                    status: 'streaming',
                    roundUid: e.roundUid
                })
                if (e.toolName !== 'dcflow_ask_user') noteReveal('tool-input', e.entityId ?? e.callId)
                if (e.replay && e.toolName !== 'dcflow_ask_user') primeReplay('tool-input', e.entityId ?? e.callId)
            },
            onToolParam: (e) => {
                noteActivity()
                accrueRoundComp(e.delta.length)
                store.upsertPending({entityId: e.entityId ?? e.callId, role: 'tool', kind: 'tool', inputAppend: e.delta, roundUid: e.roundUid})
                noteReveal('tool-input', e.entityId ?? e.callId)
                if (e.replay) primeReplay('tool-input', e.entityId ?? e.callId)
            },
            onToolResult: (e) => {
                store.upsertPending({entityId: e.entityId ?? e.callId, role: 'tool', kind: 'tool', output: e.output, status: 'done', roundUid: e.roundUid})
                noteActivity()
            },
            onToolExecuting: () => {
                setToolRoundActive(true)
                settleRound()
                noteActivity()
            },
            onUserMessage: (e) => {
                store.upsertPending({
                    entityId: e.entityId ?? (e.msgSeq != null ? `db:${e.msgSeq}` : `um-local-${e.seq}`),
                    role: 'user', content: e.message,
                })
            },
            onMessagesConfirmed: (e) => {
                revealConfirmHit(e.items)
                store.confirm(e.items)
            },
            onMessagesReset: () => {
                store.reset()
                resetReveal()
                void loadConv()
            },
            onStepStart: () => {
                setStreaming(true)
                setToolRoundActive(false)
                store.clearPending()
                resetReveal()
                resetStep(Date.now())
            },
            onReconnect: () => {
                void loadConv()
            },
            onTaskUpdated: (e) => {
                setTaskStatus((prev) => (e.status ?? prev) as typeof prev)
                setTaskPauseLevel((prev) => (e.pauseLevel ?? prev) as typeof prev)
            },
            onStepStatsUpdated: (e) => {
                setMonitorStats((prev) => ({...prev, [instId]: e.stats}))
                mergeBackend(e.stats)
                noteActivity()
                setStepTokens((prev) => ({
                    prompt: e.stats.token_prompt ?? prev?.prompt ?? 0,
                    cached: e.stats.token_cached ?? prev?.cached ?? 0,
                    completion: e.stats.token_completion ?? prev?.completion ?? 0,
                }))
            },
            onStepStatus: (e) => {
                if (e.stepId !== instId) return
                setInstStatus((prev) => (e.status ?? prev) as typeof prev)
            },
            onRetryProgress: (e) => setRetryProgress({count: e.retryCount, total: e.total}),
            onRetryClear: () => setRetryProgress(null),
            onRoundAborted: (e) => {
                if (e.roundUid) storeRef.current.dropPending(e.roundUid)
                for (const cid of e.toolCallIds ?? []) storeRef.current.dropPending(cid)
                revealDropHit([e.roundUid, ...(e.toolCallIds ?? [])])
            },
            onLlmError: (e) => {
                setLlmError(e)
                setToast(e.message || 'LLM 错误')
                setStreaming(false)
                setToolRoundActive(false)
                void loadConv()
            },
            onAnyEvent: (command) => wakeScroll(command),
        },
        matchStep,
        () => storeRef.current.lastSeq,
    )


    const systemMsg = confirmedMsgs.find((m) => m.role === 'system' && m.seq === 0)
    const sysPromptText = prepInfo?.system_prompt || systemMsg?.content || ''
    const sysPromptMsg = sysPromptText
        ? {role: 'system' as const, content: sysPromptText, seq: systemMsg?.seq ?? 0}
        : null

    const title =
        instId === 'review'
            ? '最终审查'
            : instId === 'report'
                ? '产出报告'
                : instId.startsWith('monitor-intervene')
                    ? '介入审查'
                    : instId === 'monitor-init'
                        ? '初始编排'
                        : instId.startsWith('monitor-')
                            ? `Monitor 审查 ${instId}`
                            : instId

  const isTailStep = instId === 'monitor-init' || instId === 'review' || instId === 'report'
  const handleSend = useCallback(
      async (content: string) => {
          if ((taskStatus === 'completed' || monitorSaved) && !isTailStep) {
              setRebuildPending(content)
              setRebuildOpen(true)
              return
          }
          setBusy(true)
          try {
              await api.stepIntervene(taskId, instId, 'send', content)
              loadConv()
          } catch (err) {
              setToast(err instanceof Error ? err.message : '发送失败，请稍后重试')
          } finally {
              setBusy(false)
          }
      },
      [taskId, taskStatus, monitorSaved, isTailStep, instId, loadConv],
  )

  const handleRebuildConfirm = useCallback(async () => {
      const content = rebuildPending
      setRebuildOpen(false)
      setBusy(true)
      try {
          await api.flowIntervene(taskId, 'rebuild', content, instId)
          loadConv()
      } catch (err) {
          setToast(err instanceof Error ? err.message : '重跑失败，请稍后重试')
      } finally {
          setBusy(false)
      }
  }, [taskId, rebuildPending, instId, loadConv])

  const handleForce = useCallback(
      async (content: string) => {
          setBusy(true)
          try {
              await api.stepIntervene(taskId, instId, 'force_inject', content)
              loadConv()
          } catch (err) {
              setToast(err instanceof Error ? err.message : '强制介入失败，请稍后重试')
          } finally {
              setBusy(false)
          }
      },
      [taskId, instId, loadConv],
  )

  const handleStop = useCallback(async () => {
      setBusy(true)
      try {
          await api.monitorControl(taskId, 'stop', '', instId)
          loadConv()
      } catch (err) {
          setToast(err instanceof Error ? err.message : '暂停失败，请稍后重试')
      } finally {
          setBusy(false)
      }
  }, [taskId, instId, loadConv])

  const handleResume = useCallback(async () => {
    setBusy(true)
    try {
        await api.monitorControl(taskId, 'resume', '', instId)
        loadConv()
    } catch (err) {
      setToast(err instanceof Error ? err.message : '恢复失败，请稍后重试')
    } finally {
      setBusy(false)
    }
  }, [taskId, instId])

  const handleRetry = useCallback(async () => {
    setBusy(true)
    try {
        await api.resumeStep(taskId, instId)
        await api.startTask(taskId)
        setLlmError(null)
    } catch (err) {
        setToast(err instanceof Error ? err.message : '重试失败，请稍后重试')
    } finally {
        setBusy(false)
    }
  }, [taskId, instId])

    const handleCompress = useCallback(async () => {
        setBusy(true)
        try {
            const r = await api.compressStep(taskId, instId)
            setToast(compressResultText(r))
        } catch (err) {
            setToast(err instanceof Error ? err.message : '压缩失败，请稍后重试')
        } finally {
            setBusy(false)
        }
    }, [taskId, instId])

    return (
        <>
            <div className="top-bar top-bar-monitor">
                <a className="back-btn" onClick={() => navigate(`/task/${taskId}`)}>
                    <Icon name="arrowLeft" size={13} gap={2}/>
                    返回
                </a>
                <div className="step-header">
                    <span className="monitor-title">Monitor 思考过程 — {title}</span>
                    <span className="monitor-badge">Monitor Agent</span>
                </div>
                {(!monitorSaved && (instStatus === 'stopped' ||
                    (taskStatus === 'paused' && instStatus === 'pending'))) && (
                    <button className="run-toggle-btn" onClick={handleResume} disabled={busy} title="恢复执行 Monitor">
                        <Icon name="play" size={13} gap={4}/>
                        恢复
                    </button>
                )}
            </div>
            <div
                className="content-area"
                ref={contentRef}
            >
                <div className="chat-log">
                    {(from > 0 || msgTruncated) && (
                        <div className="history-fold">
                            {from > 0 ? (
                                <button className="history-load-more" onClick={expand}>
                                    {`显示更早消息（还有 ${from} 条已加载未显示）`}
                                </button>
                            ) : (
                                <button className="history-load-more" onClick={loadEarlier} disabled={loadingMore}>
                                    {loadingMore ? '加载中...' : `加载更早消息（共 ${msgTotal ?? '?'} 条，已显示 ${restMsgs.length} 条）`}
                                </button>
                            )}
                        </div>
                    )}
                    {atHead && sysPromptMsg && <ChatMessage msg={sysPromptMsg}/>}
                    {atHead && prepInfo?.step_context && (
                        <div className="msg-user">
                            <div className="user-bubble">
                                <Markdown>{prepInfo.step_context}</Markdown>
                            </div>
                        </div>
                    )}
                    {restMsgs.slice(from).map((m, i) => {
                        const decision = decisionOf(m)
                        return (
                            <Fragment key={m.seq != null ? m.seq : i}>
                                <ChatMessage msg={m} onToggleTool={toggleTool} expandedTools={toolExpanded}
                                             autoScroll={autoScrollOn}
                                             onAutoExpandScroll={nudgeFollow}/>
                                {decision && (
                                    <div className="decision-card">
                                        <div className="dc-label">Monitor 决策: {decision.action}</div>
                                        <div className="dc-reasoning">{decision.reasoning}</div>
                                    </div>
                                )}
                            </Fragment>
                        )
                    })}
                    {sentBubbles.map((p) => (
                        <div className="msg-user" key={p.key}>
                            <div className={`user-bubble${p.status === 'streaming' ? ' sending' : ''}`}>
                                {p.content}
                                {p.status === 'streaming' && (
                                    <span className="sending-tag">
                          <span className="loading-spinner"/>
                          发送中…
                        </span>
                                )}
                            </div>
                        </div>
                    ))}
                    {liveCards.map((m) => (
                        <div className="ai-tool-inline fade-in" key={m.key}>
                            <ToolCard callId={m.entityId ?? m.key} toolName={m.toolName ?? ''}
                                      input={m.input} output={m.output}
                                      status={m.status === 'done' ? 'done' : 'running'}
                                      defaultExpanded={toolExpanded.has(m.entityId ?? m.key)}
                                      revealInput={reveal.isOwner('tool-input', m.entityId ?? m.key)}
                                      autoScroll={autoScrollOn}
                                      onToggle={() => toggleTool(m.entityId ?? m.key)}
                                      onAutoExpandScroll={nudgeFollow}/>
                        </div>
                    ))}
                    {retryProgress != null && (
                        <div className="retry-progress">
                            <Icon name="refresh" size={13} gap={8}/>
                            正在自动重试 ({retryProgress.count}/{retryProgress.total})...
                        </div>
                    )}
                    {llmError && (
                        <div className="llm-error-card">
                            <div className="error-icon">
                                <Icon name="error" size={20} gap={0}/>
                            </div>
                            <div className="error-body">
                                <strong>LLM 错误: {llmError.code || 'unknown'}</strong>
                                <div>{llmError.message || '未知错误'}</div>
                                <div className="error-detail">
                                    已重试 {llmError.retryCount || 0} 次{llmError.retryable ? '（可重试）' : '（不可重试）'}
                                    {llmError.model ? ` · 模型 ${llmError.model}` : ''}
                                </div>
                                {llmError.retryable && (
                                    <button className="retry-btn" onClick={handleRetry} disabled={busy}>
                                        <Icon name="refresh" size={13} gap={5}/>
                                        重试
                                    </button>
                                )}
                                {!llmError.retryable && (
                                    <button className="retry-btn" onClick={handleResume} disabled={busy}>
                                        <Icon name="play" size={13} gap={5}/>
                                        恢复
                                    </button>
                                )}
                            </div>
                        </div>
                    )}
                    {thinkingText && (
                        <div className="ai-thinking-inline fade-in">
                            <div className="think-box">
                                <div className="think-body" style={{display: 'block'}}>
                                    <div className="ai-text">
                                        {reveal.isOwner('thinking', thinkingPending?.entityId ?? thinkingPending?.key ?? '') ? (
                                            <SmoothText text={thinkingText} active={streaming}
                                                        streamKey={`${taskId}/${instId}/think`}
                                                        onReveal={nudgeFollow}/>
                                        ) : thinkingText}
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}
                    {(streaming || reveal.owner?.kind === 'text') && (
                        <div className="ai-block fade-in">
                            <div className="ai-text">
                                {streamText ? (
                                    reveal.isOwner('text', textPending?.entityId ?? textPending?.key ?? '') ? (
                                        <SmoothText text={streamText} active={streaming}
                                                    streamKey={`${taskId}/${instId}/text`}
                                                    onReveal={nudgeFollow}/>
                                    ) : <Markdown>{streamText}</Markdown>
                                ) : thinkingText ? null : (
                                    <span className="loading-text">
                    <span className="loading-spinner"/>
                    Monitor 正在思考...
                  </span>
                                )}
                            </div>
                        </div>
                    )}
                    {reveal.bridge && reveal.bridge.kind === 'text' && (
                        <div className="ai-block fade-in">
                            <div className="ai-text">
                                <SmoothText text={reveal.bridge.text} active={false} resume
                                            streamKey={reveal.bridge.streamKey}
                                            onDrained={releaseBridge} onReveal={nudgeFollow}/>
                            </div>
                        </div>
                    )}
                    {reveal.bridge && reveal.bridge.kind !== 'text' && (
                        <div className="ai-tool-inline">
                            <ToolCard callId={reveal.bridge.key} toolName={reveal.bridge.toolName ?? ''}
                                      input={reveal.bridge.input}
                                      status="done" defaultExpanded
                                      resumeReveal={{input: reveal.bridge.kind === 'tool-input'}}
                                      onDrained={releaseBridge}
                                      autoScroll={autoScrollOn}
                                      onAutoExpandScroll={nudgeFollow}/>
                        </div>
                    )}
                    {initialLoading ? (
                        <div className="chat-status">加载中...</div>
                    ) : confirmedMsgs.length === 0 && !streaming ? (
                        <div className="chat-status">
                            该步骤暂无 Monitor 对话记录
                            <br/>
                            <small>Monitor 只在实际产生了编排决策时运行</small>
                        </div>
                    ) : null}
                </div>
                {showJump && (
                    <button className="scroll-jump-btn" onClick={jumpToBottom} title="回到最新输出">
                        <Icon name="chevronDown" size={16} gap={0}/>
                    </button>
                )}
                <ScrollDiag/>
            </div>
            <div className="step-footer">
                <ContextMeter windowSize={contextWindow} prompt={stepTokens?.prompt ?? 0}/>
                <InterveneBar
                    mode="flow"
                    onSend={handleSend}
                    onForce={handleForce}
                    onStop={instStatus === 'active' || streaming ? handleStop : undefined}
                    onCompress={handleCompress}
                    running={instStatus === 'active' || streaming}
                    busy={busy}
                    autoScroll={autoScrollOn}
                    onToggleAutoScroll={() => setAutoScrollOn((v) => !v)}
                />
                <TokenDetails
                    prompt={stepTokens?.prompt ?? 0}
                    cached={stepTokens?.cached ?? 0}
                    completion={stepTokens?.completion ?? 0}
                    cost={(stepTokens ? (Math.max(0, stepTokens.prompt - stepTokens.cached) * powerPrices.in
                        + stepTokens.cached * powerPrices.cached
                  + stepTokens.completion * powerPrices.out) / 1e6 : 0)}
              trailing={
                (() => {
                    const st = monitorStats?.[instId]
                    const hasStats = !!st && (st.requests ?? 0) > 0
                    const live = metrics.startedAt != null
                    return (
                        <TokenMetrics
                            startedAt={metrics.startedAt} endedAt={metrics.endedAt}
                            baseAt={metrics.baseAt}
                            ttftMs={metrics.ttftSamples ? metrics.ttftMs
                                : (hasStats && (st?.ttft_samples ?? 0) > 0
                                    ? (st?.ttft_total_ms ?? 0) / (st?.ttft_samples ?? 1)
                                    : null)}
                            active={instStatus === 'active' || streaming}
                            runDurationMs={Math.max(metrics.runDurationMs, st?.run_duration_ms ?? 0)}
                            outputDurationMs={Math.max(metrics.outputDurationMs, st?.output_duration_ms ?? 0)}
                            requestCount={Math.max(metrics.requests, st?.requests ?? 0)}
                            completion={Math.max(metrics.completion, stepTokens?.completion ?? 0)}
                            roundFirstAt={live ? metrics.roundFirstAt : null}
                            roundComp={live ? metrics.roundComp : 0}
                        />
                    )
                })()
              }
                />
            </div>
            <ConfirmDialog
                open={rebuildOpen}
                title="重新执行当前 Monitor 步骤？"
                description="当前 monitor 步骤已完成，发送后将清理后续步骤的消息和产出，并重新执行当前 monitor 步骤。"
                rows={[]}
                confirmText="确认发送并重跑"
                onConfirm={handleRebuildConfirm}
                onCancel={() => setRebuildOpen(false)}
            />
            <ToastShell message={toast} onClose={() => setToast('')} duration={3000}/>
        </>
  )
}
