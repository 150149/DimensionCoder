import {memo, useEffect, useRef, useState} from 'react'
import {Markdown} from './Markdown'
import type {Message} from '../api/types'
import ToolCard from './ToolCard'
import {Icon} from './icons'

interface ChatMessageProps {
    msg: Message
    onToggleTool?: (callId: string) => void
    expandedTools?: Set<string>
    onAutoExpandScroll?: () => void
    autoScroll?: boolean
    canEdit?: boolean
    editLocked?: boolean
    onEditStart?: (seq: number) => void
    onEditEnd?: (seq: number) => void
    onEdit?: (seq: number, content: string, entityId?: string) => Promise<void>
}

export default memo(function ChatMessage({
                                             msg, onToggleTool, expandedTools, autoScroll, canEdit, editLocked,
                                             onEditStart, onEditEnd, onEdit, onAutoExpandScroll
                                         }: ChatMessageProps) {
    switch (msg.role) {
        case 'system':
            return <SystemMessage content={msg.content}/>
        case 'user':
            return <UserBubble msg={msg} canEdit={canEdit} editLocked={editLocked}
                               onEditStart={onEditStart} onEditEnd={onEditEnd} onEdit={onEdit}/>
        case 'assistant':
            return (
                <div className="ai-block fade-in">
                    <div className="ai-text">
                        <Markdown>{msg.content || ''}</Markdown>
                    </div>
                </div>
            )
        case 'tool': {
            const callId = msg.tool_call_id ?? (msg.seq != null ? `seq-${msg.seq}` : '')
            const expanded = expandedTools ? expandedTools.has(callId) : undefined
            return (
                <div className="ai-tool-inline">
                    <ToolCard
                        callId={callId}
                        toolName={msg.toolName ?? msg.tool_name ?? ''}
                        input={msg.input}
                        output={msg.output}
                        status="done"
                        defaultExpanded={expanded}
                        autoScroll={autoScroll}
                        onToggle={onToggleTool ? () => onToggleTool(callId) : undefined}
                        onAutoExpandScroll={onAutoExpandScroll}
                    />
                </div>
            )
        }
        case 'thinking':
            return (
                <div className="ai-thinking-inline fade-in">
                    <div className="think-box">
                        <div className="think-body" style={{display: 'block'}}>
                            <div className="ai-text">{msg.content}</div>
                        </div>
                    </div>
                </div>
            )
        default:
            return (
                <div className="ai-block fade-in">
                    <div className="ai-text">{msg.content}</div>
                </div>
            )
    }
})

function UserBubble({msg, canEdit, editLocked, onEditStart, onEditEnd, onEdit}: {
    msg: Message
    canEdit?: boolean
    editLocked?: boolean
    onEditStart?: (seq: number) => void
    onEditEnd?: (seq: number) => void
    onEdit?: (seq: number, content: string, entityId?: string) => Promise<void>
}) {
    const [editing, setEditing] = useState(false)
    const [draft, setDraft] = useState('')
    const [busy, setBusy] = useState(false)
    const [copied, setCopied] = useState(false)
    const taRef = useRef<HTMLTextAreaElement | null>(null)
    const copyTimer = useRef<number | null>(null)
    const seq = msg.seq
    useEffect(() => () => {
        if (seq != null) onEditEnd?.(seq)
        if (copyTimer.current != null) window.clearTimeout(copyTimer.current)
    }, [seq, onEditEnd])
    if (!canEdit || !onEdit || seq == null) {
        return (
            <div className="msg-user fade-in">
                <div className="user-bubble">{msg.content}</div>
            </div>
        )
    }
    const fit = (ta: HTMLTextAreaElement) => {
        ta.style.height = 'auto'
        ta.style.height = `${Math.min(ta.scrollHeight, 260)}px`
    }
    const stopEdit = () => {
        setEditing(false)
        onEditEnd?.(seq)
    }
    const startEdit = () => {
        if (editLocked) return
        setDraft(msg.content)
        setEditing(true)
        onEditStart?.(seq)
        requestAnimationFrame(() => {
            const ta = taRef.current
            if (ta) {
                ta.focus()
                ta.setSelectionRange(ta.value.length, ta.value.length)
                fit(ta)
            }
        })
    }
    const confirm = async () => {
        const text = draft.trim()
        if (!text || busy) return
        setBusy(true)
        try {
            await onEdit(seq, text, msg.entity_id ?? undefined)
            setEditing(false)
            onEditEnd?.(seq)
        } catch {
            setBusy(false)
        }
    }
    const handleCopy = async () => {
        try {
            await navigator.clipboard.writeText(msg.content || '')
            setCopied(true)
            if (copyTimer.current != null) window.clearTimeout(copyTimer.current)
            copyTimer.current = window.setTimeout(() => setCopied(false), 1600)
        } catch {
        }
    }
    if (editing) {
        return (
            <div className="msg-user msg-editing fade-in">
                <div className="msg-edit-box">
                    <textarea
                        ref={taRef}
                        value={draft}
                        disabled={busy}
                        onChange={(e) => {
                            setDraft(e.target.value)
                            fit(e.target)
                        }}
                        onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                                stopEdit()
                            } else if (e.key === 'Enter' && !e.shiftKey) {
                                e.preventDefault()
                                void confirm()
                            }
                        }}/>
                    <div className="msg-edit-actions">
                        <button className="edit-cancel" disabled={busy} onClick={stopEdit}>取消</button>
                        <button className="edit-confirm" disabled={busy || !draft.trim()}
                                onClick={() => void confirm()}>
                            {busy ? '提交中…' : '确认'}
                        </button>
                    </div>
                </div>
            </div>
        )
    }
    return (
        <div className="msg-user msg-editable fade-in">
            <div className="user-bubble">{msg.content}</div>
            <div className="msg-hover-actions">
                <button className="msg-edit-btn" title="编辑" disabled={editLocked} onClick={startEdit}>
                    <Icon name="edit" size={14} gap={0}/>
                </button>
                <button className={`msg-copy-btn${copied ? ' copied' : ''}`} title="复制"
                        onClick={() => void handleCopy()}>
                    <Icon name={copied ? 'check' : 'copy'} size={14} gap={0}/>
                </button>
            </div>
        </div>
    )
}

function SystemMessage({content}: { content: string }) {
    const [collapsed, setCollapsed] = useState(true)
    return (
        <div className={`msg-system fade-in${collapsed ? ' collapsed' : ''}`}>
            <div className="sys-header" onClick={() => setCollapsed((v) => !v)}>
        <span className="arrow">
          <Icon name="chevronDown" size={11} gap={0}/>
        </span>
                <span>系统提示 ({content.length} 字)</span>
            </div>
            <div className="sys-body">{content}</div>
        </div>
    )
}
