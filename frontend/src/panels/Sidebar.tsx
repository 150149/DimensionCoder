import {memo, useCallback, useEffect, useMemo, useState} from 'react'
import {Link, useLocation, useNavigate} from 'react-router-dom'
import {api} from '../api/client'
import type {TaskSummary} from '../api/types'
import ToastShell from '../components/motion/ToastShell'
import Fade from '../components/motion/Fade'
import Collapse from '../components/motion/Collapse'
import {AnimateList, MotionItem} from '../components/motion/AnimateList'
import ConfirmDialog from '../components/ConfirmDialog'
import CreateTaskModal from '../components/CreateTaskModal'
import MiniProgress from '../components/MiniProgress'
import {Icon, typeIconName} from '../components/icons'
import {useTaskPolling} from '../hooks/useTaskPolling'


function stepLabel(task: TaskSummary): string {
  const steps = task.steps || []
  if (steps.some((s) => s.status === 'active' && s.awaiting_answer)) return '等待你的回答'
  if (task.mode === 'single') {
    const chat = steps.find((s) => s.step_id === 'chat')
    return chat && chat.status === 'active' ? '对话中' : '等待输入'
  }
  if (task.mode === 'superagent') {
    const sa = steps.find((s) => s.step_id === 'superagent')
    if (sa) return sa.status === 'active' ? '编排中' : '空闲'
  }
  for (const s of steps) if (s.status === 'active') return s.title
  for (const s of steps) if (s.status === 'pending') return s.title
  if (task.status === 'completed') return '已完成'
  return task.status
}

export function formatTaskTime(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  if (d.toDateString() === now.toDateString()) {
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`
  }
  const md = `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  return d.getFullYear() === now.getFullYear() ? md : `${d.getFullYear()}-${md}`
}

export function isUnstarted(task: TaskSummary): boolean {
  if (task.mode === 'single' || task.mode === 'superagent') return false
  if (task.status !== 'active') return false
  const steps = task.steps || []
  if (steps.length === 0) return false
  return steps.every((s) => s.status === 'pending')
}

export function taskStateClass(t: TaskSummary): string {
  const steps = t.steps || []
  if (steps.some((s) => s.status === 'active' && s.awaiting_answer)) return 'st-ask'
  if (t.status === 'paused'
      && steps.some((s) => s.status === 'active' && s.human_attention === 'gate')) return 'st-gate'
  if (steps.some((s) => s.status === 'stopped')) return 'st-stopped'
  if (t.status === 'active') return 'st-active'
  if (t.status === 'paused') return 'st-paused'
  if (t.status === 'completed') return 'st-done'
  if (t.status === 'abandoned') return 'st-abandoned'
  return ''
}

function pausedFirstPending(t: TaskSummary): string | undefined {
  if (t.status !== 'paused') return undefined
  return [...(t.steps || [])].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
      .find((s) => s.status === 'pending')?.step_id
}

export const RECENT_WINDOW_MS = 30 * 86400_000

export function splitByRecency(tasks: TaskSummary[], nowMs: number): { recent: TaskSummary[]; older: TaskSummary[] } {
  const sorted = [...tasks].sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1))
  const recent: TaskSummary[] = []
  const older: TaskSummary[] = []
  for (const t of sorted) {
    const ts = Date.parse(t.updated_at)
    if (!isNaN(ts) && nowMs - ts < RECENT_WINDOW_MS) recent.push(t)
    else older.push(t)
  }
  return {recent, older}
}

const OLDER_PAGE = 50

function taskCardSig(t: TaskSummary): string {
  const steps = (t.steps || []).map((s) =>
      `${s.step_id}:${s.title}:${s.status}:${s.sort_order ?? ''}:${s.human_attention ?? ''}:${s.awaiting_answer ? 1 : 0}`)
      .join(',')
  return `${t.title}|${t.type}|${t.status}|${t.mode ?? ''}|${t.updated_at}|${steps}`
}

interface CreatedInfo {
  taskId: string
  title: string
}

interface SidebarProps {
  open?: boolean
  onClose?: () => void
}

const noop = () => {
}

interface TaskCardProps {
  task: TaskSummary
  selected: boolean
  onOpen: (task: TaskSummary) => void
  onStart: (taskId: string, thenNavigate: boolean) => void
}

const TaskCard = memo(function TaskCard({task, selected, onOpen, onStart}: TaskCardProps) {
  const stateClass = taskStateClass(task)
  return (
      <MotionItem
          className={`task-card${selected ? ' selected' : ''}${stateClass ? ` ${stateClass}` : ''}`}
          onClick={() => onOpen(task)}
      >
        <div className="title">
          <span className="type-icon">
            <Icon name={task.mode === 'single' ? 'message'
                : task.mode === 'superagent' ? 'compass'
                    : typeIconName(task.type)} size={14}/>
          </span>
          {task.title || 'Untitled'}
        </div>
        <MiniProgress steps={task.steps || []} pausedPendingId={pausedFirstPending(task)}/>
        <div className="meta">
          <span>{stepLabel(task)}</span>
          <span>{formatTaskTime(task.updated_at)}</span>
        </div>
        {isUnstarted(task) && (
            <button
                className="resume-btn"
                onClick={(e) => {
                  e.stopPropagation()
                  onStart(task.id, false)
                }}
            >
              <Icon name="play" size={12}/>
              启动
            </button>
        )}
      </MotionItem>
  )
})

export default function Sidebar({open = false, onClose = noop}: SidebarProps) {
  const navigate = useNavigate()
  const location = useLocation()
  const [tasks, setTasks] = useState<TaskSummary[]>([])
  const [desc, setDesc] = useState('')
  const [creating, setCreating] = useState(false)
  const [configReady, setConfigReady] = useState(false)
  const [configError, setConfigError] = useState('')
  const [createdTask, setCreatedTask] = useState<CreatedInfo | null>(null)
  const [error, setError] = useState('')
  const [refreshTick, setRefreshTick] = useState(0)
  const [confirmRestart, setConfirmRestart] = useState(false)
  const [restartMsg, setRestartMsg] = useState('')
  const [wsModalOpen, setWsModalOpen] = useState(false)
  const [olderOpen, setOlderOpen] = useState(false)
  const [olderLimit, setOlderLimit] = useState(OLDER_PAGE)


  const loadTasks = useCallback(() => api.listTasks().then((data) => {
    setTasks((prev) => {
      const byId = new Map(prev.map((t) => [t.id, t]))
      return data.tasks.map((t) => {
        const old = byId.get(t.id)
        return old && taskCardSig(old) === taskCardSig(t) ? old : t
      })
    })
  }), [])
  useTaskPolling(5000, loadTasks, [loadTasks, refreshTick])

  useEffect(() => {
    api
        .getConfig()
        .then((cfg) => {
          const ok = cfg.hasApiKey && !!cfg.lightModel && !!cfg.powerModel
          setConfigReady(ok)
          setConfigError(ok ? '' : '请先在设置页配置 LLM 与双模型')
        })
        .catch(() => {
          setConfigReady(false)
          setConfigError('请先在设置页配置 LLM 与双模型')
        })
  }, [])

  const pathMatch = location.pathname.match(/^\/task\/([^/]+)/)
  const selectedId = pathMatch ? pathMatch[1] : null

  const {recent, older} = useMemo(() => splitByRecency(tasks, Date.now()), [tasks])

  useEffect(() => {
    if (!selectedId) return
    const idx = older.findIndex((t) => t.id === selectedId)
    if (idx < 0) return
    setOlderOpen(true)
    setOlderLimit((n) => Math.max(n, idx + 1))
  }, [older, selectedId])

  const handleOpen = useCallback((t: TaskSummary) => {
    navigate(t.mode === 'single' ? `/task/${t.id}/chat`
        : t.mode === 'superagent' ? `/task/${t.id}/superagent`
            : `/task/${t.id}`)
  }, [navigate])

  const handleCreate = async () => {
    const text = desc.trim()
    if (!text || creating) return
    let cfgOk = false
    try {
      const cfg = await api.getConfig()
      cfgOk = cfg.hasApiKey && !!cfg.lightModel && !!cfg.powerModel
    } catch {
      cfgOk = false
    }
    if (!cfgOk) {
      setConfigReady(false)
      setConfigError('请先在设置页配置 LLM 与双模型')
      return
    }
    setWsModalOpen(true)
  }

  const doCreate = async (workspaceDir?: string, taskMode?: 'flow' | 'superagent' | 'single') => {
    setCreating(true)
    try {
      const extra: { workspace_dir?: string; mode?: 'flow' | 'superagent' | 'single' } = {}
      if (workspaceDir) extra.workspace_dir = workspaceDir
      if (taskMode === 'single') extra.mode = 'single'
      if (taskMode === 'superagent') extra.mode = 'superagent'
      const res = Object.keys(extra).length
          ? await api.createTask(desc.trim(), extra)
          : await api.createTask(desc.trim())
      setDesc('')
      if (taskMode === 'single') {
        setCreatedTask(null)
        loadTasks()
        navigate(`/task/${res.task_id}/chat`)
        return
      }
      if (taskMode === 'superagent') {
        setCreatedTask(null)
        loadTasks()
        navigate(`/task/${res.task_id}/superagent`)
        return
      }
      setCreatedTask({taskId: res.task_id, title: res.title})
      loadTasks()
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建失败，请稍后重试')
    } finally {
      setCreating(false)
    }
  }

  const handleStart = useCallback(async (taskId: string, thenNavigate: boolean) => {
    try {
      await api.startTask(taskId)
      setCreatedTask((cur) => (cur && cur.taskId === taskId ? null : cur))
      if (thenNavigate) navigate(`/task/${taskId}`)
      else loadTasks()
    } catch (err) {
      setError(err instanceof Error ? err.message : '启动失败，请稍后重试')
    }
  }, [navigate, loadTasks])

  const handleGracefulRestart = async () => {
    try {
      const res = await api.gracefulRestart('restart')
      setRestartMsg(res.message || '已请求优雅重启')
    } catch (err) {
      setError(err instanceof Error ? err.message : '请求失败，请稍后重试')
    }
  }

  return (
      <>
        <Fade show={open} className="sidebar-backdrop" onClick={onClose}/>
        <aside className={`sidebar${open ? ' open' : ''}`}>
          <div className="header">
            <span className="dot"/> 工作流任务
          </div>
          <ToastShell
              variant="success"
              duration={10000}
              message={
                createdTask
                    ? ((tasks.find((x) => x.id === createdTask.taskId)?.steps || []).length > 0
                        ? `任务已创建：${createdTask.title}`
                        : `任务已创建：${createdTask.title}（AI 正在生成流程…）`)
                    : ''
              }
              onClose={() => setCreatedTask(null)}/>
          <div className="task-list">
            {tasks.length === 0 ? (
                <div className="empty-state fade-in">
                  暂无任务
                  <br/>
                  在下方输入描述创建第一个任务
                </div>
            ) : (
                <>
                  <AnimateList>
                    {recent.map((t) => (
                        <TaskCard key={t.id} task={t} selected={selectedId === t.id}
                                  onOpen={handleOpen} onStart={handleStart}/>
                    ))}
                  </AnimateList>
                  {older.length > 0 && (
                      <div className="older-section">
                        <button
                            type="button"
                            className={`older-toggle${olderOpen ? ' open' : ''}`}
                            aria-expanded={olderOpen}
                            onClick={() => setOlderOpen((v) => !v)}
                            title="更新于 30 天前的会话"
                        >
                          <span className="older-arrow"><Icon name="chevronRight" size={11} gap={0}/></span>
                          更早的会话
                          <span className="older-count">{older.length}</span>
                        </button>
                        <Collapse open={olderOpen} className="older-group">
                          <AnimateList>
                            {older.slice(0, olderLimit).map((t) => (
                                <TaskCard key={t.id} task={t} selected={selectedId === t.id}
                                          onOpen={handleOpen} onStart={handleStart}/>
                            ))}
                          </AnimateList>
                          {older.length > olderLimit && (
                              <button
                                  type="button"
                                  className="older-more"
                                  onClick={() => setOlderLimit((n) => n + OLDER_PAGE)}
                              >
                                显示更多（剩余 {older.length - olderLimit}）
                              </button>
                          )}
                        </Collapse>
                      </div>
                  )}
                </>
            )}
          </div>
          <div className="new-task-box">
        <textarea
            placeholder="描述你需要做什么…"
            rows={3}
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
        />
            {configError && (
                <div style={{color: 'var(--red)', fontSize: 12, marginTop: 4}}>{configError}</div>
            )}
            <div className="actions">
              <button className="primary" onClick={handleCreate} disabled={!configReady || creating}>
                启动 <Icon name="arrowRight" size={13} gap={2}/>
              </button>
              <Link className="gear-btn" to="/settings" title="设置">
                <Icon name="settings" size={15}/>
              </Link>
              <button
                  className="gear-btn"
                  onClick={() => setConfirmRestart(true)}
                  title="优雅重启服务（等待当前命令完成后重启）"
              >
                <Icon name="refresh" size={14}/>
              </button>
            </div>
          </div>
          <ToastShell message={error} onClose={() => setError('')} duration={3000}/>
          <ToastShell variant="success" duration={3000} message={restartMsg}
                      onClose={() => setRestartMsg('')}/>
          <CreateTaskModal
              open={wsModalOpen}
              onConfirm={(workspaceDir, taskMode) => {
                setWsModalOpen(false)
                void doCreate(workspaceDir, taskMode)
              }}
              onCancel={() => setWsModalOpen(false)}
          />
          <ConfirmDialog
              open={confirmRestart}
              title="优雅重启服务"
              rows={[]}
              confirmText="重启"
              description="将等待当前正在执行的命令完成后自动重启；期间不再启动新命令，运行中的任务会从待执行恢复（可重试），无进度损失。"
              onCancel={() => setConfirmRestart(false)}
              onConfirm={() => {
                setConfirmRestart(false)
                handleGracefulRestart()
              }}
          />
        </aside>
      </>
  )
}
