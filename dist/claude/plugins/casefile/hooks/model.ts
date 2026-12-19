export type Holder = { session: string; continued_in: string | null; last_active: string | null }

export type Git = { dirty: number | null; upstream: boolean; ahead: number | null; behind: number | null }

export type Workspace = {
  ref: string
  kind: string
  path: string
  branch: string | null
  live: string
  git: Git | null
}

export type OpenItem = { ref: string; kind: string; content: string }

export type Task = {
  ref: string
  title: string
  status: 'todo' | 'active' | 'blocked' | 'done'
  summary: string
  external_ref: string | null
  claimed_by: string | null
  claimed_at: string | null
  has_plan: boolean
  plan_updated_at: string | null
  holder: Holder | null
  open_items: OpenItem[]
  workspaces: Workspace[]
}

export type Case = {
  ref: string
  title: string
  status: string
  summary: string
  updated_at: string
  has_plan: boolean
  plan_updated_at: string | null
  task_counts: Record<string, number>
  open_items: number
  tasks: Task[]
  warnings: string[]
}

/** A row of `claude agents --json`. */
export type Agent = {
  sessionId?: string
  name?: string
  kind?: string
  status?: string
  waitingFor?: string
}

/** A log line as `casefile --json resume` gives it. */
export type Log = { ref: string; task_id: number | null; kind: string; content: string }

/** The parts of `casefile --json resume` the overview needs; logs oldest first. */
export type Digest = { open_items: Log[]; recent_logs: Log[] }

export type Screen = { kind: 'case' } | { kind: 'overview' } | { kind: 'task'; ref: string } | { kind: 'plan'; ref: string; from: string | null }


export function pickCase(
  here: readonly { case: string; case_status: string }[],
  mine: readonly { case_id: number }[],
): string | null {
  const open = here.filter(h => h.case_status === 'open' || h.case_status === 'paused').map(h => h.case)
  const claimed = mine.map(t => `C${t.case_id}`)
  return open.find(ref => claimed.includes(ref)) ?? open[0] ?? claimed[0] ?? null
}


export type Claimant = { text: string; tone: 'self' | 'busy' | 'waiting' | 'quiet' }

/** casefile's UTC timestamps as milliseconds. */
export function parseUtc(ts: string): number {
  return Date.parse(`${ts.replace(' ', 'T')}Z`)
}

export function ago(ts: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - parseUtc(ts)) / 60000))
  if (minutes < 60) return `${minutes}m ago`
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)}h ago`
  return `${Math.floor(minutes / (24 * 60))}d ago`
}

/** Local time of day, with seconds. */
export function clockTime(ms: number): string {
  const d = new Date(ms)
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':')
}

export function claimant(task: Task, me: string, agents: readonly Agent[], now: number): Claimant | null {
  if (!task.claimed_by) return null
  const session = task.holder?.session ?? task.claimed_by
  if (session === me) return { text: 'this session', tone: 'self' }
  const rows = agents.filter(a => a.sessionId === session)
  const agent = rows.find(a => a.status) ?? rows[0]
  const name = agent?.name ?? `session ${session.slice(0, 8)}`
  if (agent?.status === 'waiting') {
    return { text: `${name} · waiting: ${agent.waitingFor ?? 'for you'}`, tone: 'waiting' }
  }
  if (agent?.status === 'busy') return { text: `${name} · working`, tone: 'busy' }
  if (agent?.status) return { text: `${name} · idle`, tone: 'quiet' }
  const last = task.holder?.last_active
  const seen = last
    ? `last active ${ago(last, now)}`
    : `claimed ${task.claimed_at ? ago(task.claimed_at, now) : ''}, activity unknown`
  return { text: `${name} · ${agent ? 'not running · ' : ''}${seen}`, tone: 'quiet' }
}


export type Overview = {
  blockers: Log[]
  /** `task` null: logged on the case. */
  next: { task: Task | null; items: Log[] }[]
  decisions: Log[]
  done: Log[]
}

const RECENT = 5

export function overview(c: Case, digest: Digest): Overview {
  const next = digest.open_items.filter(o => o.kind === 'next')
  const latest = (kind: string) => digest.recent_logs.filter(l => l.kind === kind).slice(-RECENT).reverse()
  return {
    blockers: digest.open_items.filter(o => o.kind === 'blocker'),
    next: [null, ...ordered(c.tasks)]
      .map(task => ({ task, items: next.filter(o => logTask(o) === (task?.ref ?? null)) }))
      .filter(group => group.items.length > 0),
    decisions: latest('decision'),
    done: latest('done'),
  }
}

export function logTask(l: Log): string | null {
  return l.task_id === null ? null : `T${l.task_id}`
}


export function changedSince(c: Case, startedAt: number): boolean {
  return parseUtc(c.updated_at) >= Math.floor(startedAt / 1000) * 1000
}

/** Unfinished tasks first, each group in its own order. */
export function ordered(tasks: readonly Task[]): Task[] {
  return [...tasks.filter(t => t.status !== 'done'), ...tasks.filter(t => t.status === 'done')]
}

/** `T1 …: text` and `W1 (T1) text` belong to T1. */
export function warningsFor(c: Case, ref: string): string[] {
  return c.warnings.filter(w => w.startsWith(`${ref} `) || w.includes(`(${ref})`))
}

/** On one line, cut to fit: a label that does not fit is not drawn. */
export function fit(text: string, width: number): string {
  const line = text.replace(/\s+/g, ' ').trim()
  const room = Math.max(1, Math.floor(width))
  return line.length <= room ? line : `${line.slice(0, room - 1)}…`
}

/** One drawing holds 100,000 characters; the other boxes need some of them. */
const PLAN_LIMIT = 80000

export function planText(text: string, ref: string): string {
  // Markdown refuses control characters other than tab and newline
  const clean = text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
  if (clean.length <= PLAN_LIMIT) return clean
  return `${clean.slice(0, PLAN_LIMIT)}\n\n… cut here. All of it: \`casefile plan show ${ref}\``
}

export function gitLine(g: Git | null): string {
  if (!g) return ''
  const parts = [g.dirty ? `${g.dirty} uncommitted` : 'clean']
  if (!g.upstream) parts.push('no upstream')
  if (g.ahead) parts.push(`↑${g.ahead} unpushed`)
  if (g.behind) parts.push(`↓${g.behind} behind`)
  return parts.join(' · ')
}
