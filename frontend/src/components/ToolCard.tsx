import {useCallback, useEffect, useRef, useState} from 'react'
import Collapse from './motion/Collapse'
import {useSmoothStreamContent} from '../hooks/useSmoothStream'
import {Icon, toolIconName} from './icons'

interface ToolCardProps {
  callId: string
  toolName: string
  input: unknown
  output?: string
  status: 'running' | 'done'
  defaultExpanded?: boolean
  onToggle?: () => void
  autoScroll?: boolean
  onAutoExpandScroll?: () => void
  revealInput?: boolean
  resumeReveal?: { input?: boolean }
  onDrained?: () => void
}

const TOOL_LABELS: Record<string, string> = {
  list_dir: '浏览目录',
  read_file: '读取文件',
  write_file: '写入文件',
  edit_file: '修改文件',
  search_code: '搜索代码',
  run_code: '执行代码',
  read_doc: '读取文档',
  step_done: '步骤完成',
  list_steps: '查看步骤',
  adjust_flow: '调整流程',
  sim: '模拟器',
  ask_user: '向用户提问',
  read_step_messages: '读取步骤对话',
  send_message: '发送消息',
  wait_step_rounds: '等待步骤推进',
  get_decompiled_code: '反编译',
  extract_constants: '常量提取',
  search_bytes: '字节搜索',
  solve_z3: 'Z3求解',
}

function stripPrefix(name: string): string {
  return name.startsWith('dcflow_') ? name.slice(7) : name
}

function SmoothInputText({text, callId, done, resume, onDrained, onReveal}: {
  text: string, callId: string, done?: boolean, resume?: boolean, onDrained?: () => void,
  onReveal?: () => void
}) {
  const shown = useSmoothStreamContent(text, {
    enabled: true, inputComplete: done === true, streamKey: `tool-input/${callId}`, resume, onDrained,
  })
  const lastLenRef = useRef(-1)
  useEffect(() => {
    if (shown.length === lastLenRef.current) return
    lastLenRef.current = shown.length
    onReveal?.()
  }, [shown, onReveal])
  return <>{shown}{(done !== true || shown !== text) && <span className="stream-cursor"/>}</>
}

function inputSummary(toolName: string, input: unknown): string {
  if (input == null) return ''
  let o: Record<string, unknown> | null = null
  if (typeof input === 'object') {
    o = input as Record<string, unknown>
  } else if (typeof input === 'string' && input.trim()) {
    try {
      o = JSON.parse(input) as Record<string, unknown>
    } catch {
      return input.trim().split('\n')[0].slice(0, 80)
    }
  }
  if (!o) return ''
  const pick = (keys: string[]): string => {
    for (const k of keys) {
      const v = o[k]
      if (typeof v === 'string' && v.trim()) return v.trim()
      if (typeof v === 'number') return String(v)
    }
    return ''
  }
  let s = ''
  const t = stripPrefix(toolName)
  if (t === 'run_code') {
    s = pick(['description']).split('\n')[0]
    if (!s) s = pick(['code']).split('\n')[0]
  } else if (t === 'search_code') s = pick(['pattern', 'query']).split('\n')[0]
  else if (t === 'adjust_flow') s = pick(['action', 'reasoning'])
  else if (t === 'ask_user') s = pick(['question']).split('\n')[0]
  else if (t === 'sim') {
    const action = pick(['action'])
    const addr = pick(['until_addr', 'addr'])
    if (action === 'run') s = addr ? `模拟执行至 ${addr}` : '模拟执行'
    else if (action === 'patch') s = addr ? `修改内存 ${addr} 字节` : '修改内存字节'
    else if (action === 'mem') {
      const size = pick(['size'])
      s = addr ? `读取内存 ${addr}${size ? `（${size} 字节）` : ''}` : '读取内存'
    } else if (action === 'dump') s = addr ? `导出内存 ${addr} 到文件` : '导出内存到文件'
    else if (action === 'write') s = addr ? `写入内存 ${addr}` : '写入内存'
    else if (action === 'load') {
      const exe = pick(['exe'])
      s = exe ? `加载程序 ${exe.split(/[\\/]/).pop()}` : '加载程序'
    } else if (action === 'regs') s = '查看寄存器状态'
    else if (action === 'hook') s = '开启执行流记录'
    else if (action === 'snapshot') s = '保存运行快照'
    else if (action === 'restore') s = '恢复运行快照'
    else if (action === 'replay') s = '重放输入验证'
    else if (action === 'trace') s = '查看执行流记录'
    else if (action === 'dyncode') s = '查看动态生成代码'
    else if (action === 'antidbg') s = '反调试行为报告'
    else if (action === 'output') s = '查看程序输出'
    else if (action === 'status') s = '查看模拟器状态'
    else if (action === 'cleanup') s = '清理模拟器会话'
    else if (action === 'deobf') s = addr ? `去混淆分析 ${addr}` : '去混淆分析'
    else if (action === 'fixcfg') s = addr ? `控制流推演 ${addr}` : '控制流推演'
    else if (action === 'symexec') s = addr ? `符号执行 ${addr}` : '符号执行'
    else if (action === 'blackhole') s = '黑洞探测报告'
    else if (action === 'fast' || action === 'ff') s = addr ? `安全区快跑至 ${addr}` : '安全区快跑'
    else if (action === 'batch') {
      const cmds = o['commands']
      const n = Array.isArray(cmds) ? cmds.length : 0
      const d = pick(['description'])
      const head = n ? `批量执行 ${n} 条命令` : '批量执行命令序列'
      s = d ? `${head}：${d}` : head
    } else if (action === 'script') {
      const d = pick(['description'])
      s = d ? `脚本驱动模拟器：${d}` : '脚本驱动模拟器'
    } else if (action === 'reset') s = '重置模拟器会话'
    else if (action) s = `模拟器操作：${action}`
  } else if (t === 'read_step_messages') {
    const sid = pick(['step_id'])
    const start = pick(['start'])
    s = sid && start ? `${sid}（从 #${start} 起）` : sid
  } else if (t === 'send_message') {
    const sid = pick(['step_id'])
    const msg = pick(['message']).split('\n')[0]
    s = sid && msg ? `${sid}：${msg}` : (sid || msg)
  } else if (t === 'wait_step_rounds') {
    const sid = pick(['step_id'])
    const n = pick(['n'])
    s = sid ? `${sid} 新增 ${n || '?'} 轮` : (n ? `等待新增 ${n} 轮` : '')
  } else s = pick(['path', 'file_path', 'dir_path', 'file', 'doc', 'fn', 'title'])
  return s
}

export function formatInput(input: unknown): string {
  if (input == null) return '{}'
  if (typeof input === 'string') return input
  try {
    return JSON.stringify(input, null, 2)
  } catch {
    return String(input)
  }
}

export default function ToolCard({
                                   callId,
                                   toolName,
                                   input,
                                   output,
                                   status,
                                   defaultExpanded,
                                   onToggle,
                                   autoScroll,
                                   onAutoExpandScroll,
                                   revealInput,
                                   resumeReveal,
                                   onDrained,
                                 }: ToolCardProps) {
  const [prevDefault, setPrevDefault] = useState(defaultExpanded)
  const [manual, setManual] = useState<boolean | null>(null)
  if (defaultExpanded !== prevDefault) {
    setPrevDefault(defaultExpanded)
    setManual(null)
  }
  const [uncontrolled] = useState(defaultExpanded === true || status === 'running')
  const expanded = manual ?? (defaultExpanded !== undefined ? defaultExpanded : uncontrolled)

  const inputRef = useRef<HTMLPreElement>(null)
  const outputRef = useRef<HTMLPreElement>(null)
  const trimmedOutput = output != null && output.length > 20000 ? `${output.slice(0, 20000)}…` : output
  const inputText = formatInput(input)
  const outputText = trimmedOutput ?? ''
  const autoScrollRef = useRef(autoScroll)
  autoScrollRef.current = autoScroll
  const expandedRef = useRef(expanded)
  expandedRef.current = expanded
  const wasRunningRef = useRef(status === 'running')
  if (status === 'running') wasRunningRef.current = true
  const wasRunning = wasRunningRef.current
  useEffect(() => {
    if (autoScroll && expanded && inputRef.current) {
      inputRef.current.scrollTop = inputRef.current.scrollHeight
    }
  }, [inputText, autoScroll, expanded])
  useEffect(() => {
    if (autoScroll && expanded && outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight
    }
  }, [outputText, autoScroll, expanded])

  const autoExpandCbRef = useRef(onAutoExpandScroll)
  autoExpandCbRef.current = onAutoExpandScroll
  const followInputReveal = useCallback(() => {
    if (!autoScrollRef.current || !expandedRef.current) return
    const el = inputRef.current
    if (el) el.scrollTop = el.scrollHeight
    autoExpandCbRef.current?.()
  }, [])
  useEffect(() => {
    if (!expanded || manual !== null) return
    const iv = setInterval(() => autoExpandCbRef.current?.(), 200)
    const stop = setTimeout(() => clearInterval(iv), 2000)
    return () => {
      clearInterval(iv);
      clearTimeout(stop)
    }
  }, [expanded, manual])

  const toggle = () => {
    setManual(!expanded)
    onToggle?.()
  }

  const label = TOOL_LABELS[stripPrefix(toolName)] ?? (toolName || '(工具)')
  const summary = inputSummary(toolName, input)

  return (
      <div className={`tool-panel${expanded ? ' expanded' : ''}`}>
        <div className="tool-header" onClick={toggle}>
        <span className="tool-arrow">
          <Icon name="chevronRight" size={11} gap={0}/>
        </span>
          <span className="tool-icon">
          <Icon name={toolIconName(toolName)} size={14} gap={0}/>
        </span>
          <span className="tool-name">{label}</span>
          {!expanded && summary && <span className="tool-summary" title={summary}>{summary}</span>}
          {status === 'running' && <span className="loading-spinner"/>}
        </div>
        <Collapse open={expanded} keepMounted className="tool-body">
          {(input == null || input !== '') && (
              <div className="tool-section">
                <div className="tool-section-label">输入</div>
                <pre ref={inputRef}>
                  {(wasRunning && revealInput) || resumeReveal?.input
                      ? <SmoothInputText text={inputText} callId={callId} done={status !== 'running'}
                                         resume={resumeReveal?.input}
                                         onReveal={followInputReveal}
                                         onDrained={resumeReveal?.input ? onDrained : undefined}/>
                      : inputText}
                </pre>
              </div>
          )}
          {trimmedOutput != null && trimmedOutput !== '' && (
              <div className="tool-section">
                <div className="tool-section-label">输出</div>
                <pre ref={outputRef}>{trimmedOutput}</pre>
              </div>
          )}
        </Collapse>
      </div>
  )
}
