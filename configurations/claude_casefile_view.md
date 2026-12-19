---
created: 2026-12-19
tool: claude
tags: [ai, plugin, casefile, mod]
---
<!-- SYNAPSES -->
- **up:** [claude_casefile](claude_casefile.md)
***
<!-- /SYNAPSES -->

# Claude plugin: casefile pane

<!-- TOC -->
- [Usage](#usage)
- [How it works](#how-it-works)
- [Files](#files)
- [Model](#model)
  - [Pick the case](#pick-the-case)
  - [Who works on a task](#who-works-on-a-task)
  - [Overview](#overview)
  - [Text](#text)
- [Drawing](#drawing)
  - [Palette](#palette)
  - [Parts](#parts)
  - [Screens](#screens)
- [Hooks](#hooks)
  - [Read state](#read-state)
  - [Open and close](#open-and-close)
  - [Register](#register)
- [The view skill](#the-view-skill)
<!-- /TOC -->

A pane beside the transcript with the current case, its tasks, who works on
them, and warnings. It opens plans too, so their text stays out of Claude's
context. Part of the [casefile plugin](claude_casefile.md); read-only.

It is a [mod](https://code.claude.com/docs/en/plugins/mods/overview): code
Claude Code runs inside the session and lets draw.

## Usage

`/casefile:view` opens the pane with the keyboard, or closes it. Typed while
Claude works, it waits for the turn to end.

The pane also opens by itself, without taking the keyboard, when a casefile
command in this session changes the case. After a close, the next change opens
it again.

| Key | Does |
|---|---|
| `1`–`9` | open a task |
| `o` | overview: open items of the whole case, recent decisions and results |
| `p` | plan of the case or task on screen |
| `h` | back |
| `r` | reload |
| `q` | close |
| Ctrl+X Tab, or a click | give the pane the keyboard |

Claude Code decides where it fits: beside the transcript from 110 columns, else
above the prompt. A pane that opens by itself needs 144 columns, or 110 once you
have opened it with the command; closing it with Ctrl+X X takes that back to 144.

## How it works

```text
/casefile:view ─┐
casefile … ─────┼→ refresh → casefile --json here, task ls --mine   which case
timer, 15 s ────┘         → casefile --json status C<n>            its state
                          → claude agents --json --all             who is active
                                    ↓
                              ui.render → pane
```

The plan and overview screens add one call each, while they are open:
`casefile plan show <ref>` and `casefile --json resume C<n> --logs 50`.

* **State comes from the CLI**, never from the database. The calls pass this
  session's id, so claims [follow the conversation](claude_casefile.md#claims).
* **The timer** runs only while the pane is drawn, and skips the case lookup.
* **Nothing is kept** between loads: after a reload it is read again.

## Files

```json tangle:~/.claude/plugins/casefile/hooks/hooks.json
{ "modules": ["./register.tsx"] }
```

`claude --plugin-dir <plugin folder>` makes Claude Code write the type
declarations there (ignored by git). `tsc -p <plugin folder>` then checks the
code.

```json tangle:~/.claude/plugins/casefile/tsconfig.json
{
  "extends": "./.claude-plugin/types/tsconfig.json"
}
```

## Model

Everything that needs no Claude Code: plain functions, tested on their own.

```ts tangle:~/.claude/plugins/casefile/hooks/model.ts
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
```

### Pick the case

The folder decides; claims settle it when several cases share the folder, and
find the case when the folder belongs to none. `here` lists the latest updated
case first, and closed ones too.

```ts tangle:~/.claude/plugins/casefile/hooks/model.ts
export function pickCase(
  here: readonly { case: string; case_status: string }[],
  mine: readonly { case_id: number }[],
): string | null {
  const open = here.filter(h => h.case_status === 'open' || h.case_status === 'paused').map(h => h.case)
  const claimed = mine.map(t => `C${t.case_id}`)
  return open.find(ref => claimed.includes(ref)) ?? open[0] ?? claimed[0] ?? null
}
```

### Who works on a task

`holder` from the CLI says which session has the claim now and when it last
wrote. `claude agents` says what that session is doing, if it knows it. It can
list a conversation twice, an ended run beside the live one; only a live one has
a `status`.

```ts tangle:~/.claude/plugins/casefile/hooks/model.ts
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
```

### Overview

Open items on the case itself come first: the task screens don't show them.

```ts tangle:~/.claude/plugins/casefile/hooks/model.ts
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
```

### Text

A change is told from a read by the case's `updated_at`, so there is no list of
writing commands to keep up to date. Timestamps have whole seconds.

```ts tangle:~/.claude/plugins/casefile/hooks/model.ts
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
```

## Drawing

A focus line, then one bordered box per group; its color says what it holds.

| Box | Color | Case | Task | Plan |
|---|---|---|---|---|
| Keys | teal | overview, plan, reload, close | back, plan, reload, close | back, reload, close |
| Facts | amber | title, status, counts | summary, ref, claimant, workspaces | whose plan, when updated |
| Warnings | warn | all | the task's | — |
| Content | orange | tasks | open next steps and blockers | the plan |

The overview has the keys, then what blocks (red), what to do (orange), what was
decided (amber) and what is done (teal).

### Palette

From [redox](https://github.com/joakimmj/redox.nvim) (dark). Accents only: body
text keeps the theme's color, so it stays readable on any background.

```ts tangle:~/.claude/plugins/casefile/hooks/redox.ts
const REDOX = {
  teal: '#7EC1AE',
  orange: '#E3A36F',
  amber: '#D6C38A',
  warn: '#E3B86F',
  hint: '#98C3B1',
  red: '#CD8980',
  subtle: '#919D9B',
} as const

export default REDOX
```

### Parts

The file holds no `$`: handlers come in from the [hooks](#hooks).

```tsx tangle:~/.claude/plugins/casefile/hooks/view.tsx
import type { Elements, RenderElement } from 'claude-code'

import type { Agent, Case, Claimant, Digest, Log, Screen, Task } from './model'
import { ago, claimant, clockTime, fit, gitLine, logTask, ordered, overview, planText, warningsFor } from './model'
import REDOX from './redox'

// Every surface has these four, typed alike
export type ViewElements = Pick<Elements['terminal'], 'Box' | 'Text' | 'Button' | 'Markdown'>

export type Handlers = {
  onTask: (ref: string) => void
  onPlan: (ref: string) => void
  onOverview: () => void
  onBack: () => void
  onReload: () => void
  onClose: () => void
}

export type ViewProps = Handlers & {
  elements: ViewElements
  width: number
  isFocused: boolean
  screen: Screen
  current: Case | null
  plan: string | null
  digest: Digest | null
  error: string | null
  readAt: number
  now: number
  me: string
  agents: readonly Agent[]
}

const STATUS = {
  todo: { mark: '○', color: REDOX.subtle },
  active: { mark: '●', color: REDOX.orange },
  blocked: { mark: '■', color: REDOX.red },
  done: { mark: '✓', color: REDOX.teal },
} as const

const TONE: Record<Claimant['tone'], string> = {
  self: REDOX.hint,
  busy: REDOX.teal,
  waiting: REDOX.warn,
  quiet: REDOX.subtle,
}
```

Keys work only while the pane has the keyboard, so the focus line is always there.
The key box shows when the state was last read: a reload that finds nothing new
still shows.

```tsx tangle:~/.claude/plugins/casefile/hooks/view.tsx
function Focus({ elements, isFocused }: Pick<ViewProps, 'elements' | 'isFocused'>) {
  const { Text } = elements
  if (isFocused) return <Text color={REDOX.orange}>● focused</Text>
  return (
    <Text>
      <Text color={REDOX.subtle}>○ unfocused</Text>
      <Text color={REDOX.hint}> — ctrl+x tab or click to focus</Text>
    </Text>
  )
}

type GroupProps = {
  elements: ViewElements
  width: number
  color: string
  title?: string
  /** Dim, at the right of the title. */
  aside?: string
  children?: unknown
}

function Group({ elements, width, color, title, aside = '', children }: GroupProps) {
  const { Box, Text } = elements
  const inner = innerWidth(width)
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={color} paddingX={1}>
      {title && (
        <Box flexDirection="row" justifyContent="space-between">
          <Text bold color={color}>{fit(title, inner - aside.length - 1)}</Text>
          {aside && <Text color={REDOX.subtle}>{aside}</Text>}
        </Box>
      )}
      {title && <Text color={color}>{'─'.repeat(inner)}</Text>}
      {children as RenderElement}
    </Box>
  )
}

/** Inside a border and its padding. */
function innerWidth(width: number): number {
  return Math.max(10, width - 4)
}

function Keys(p: ViewProps) {
  const { Box, Text, Button } = p.elements
  const ref = p.screen.kind === 'task' ? p.screen.ref : p.current?.ref
  const target = p.screen.kind === 'task' ? p.current?.tasks.find(t => t.ref === ref) : p.current
  return (
    <Group elements={p.elements} width={p.width} color={REDOX.teal}>
      <Box flexDirection="row" justifyContent="space-between">
        <Box flexDirection="row" gap={2}>
          {p.screen.kind !== 'case' && <Button plain key="back" hotkey="h" label="back" onPress={p.onBack} />}
          {p.screen.kind === 'case' && p.current && (
            <Button plain key="overview" hotkey="o" label="overview" onPress={p.onOverview} />
          )}
          {(p.screen.kind === 'case' || p.screen.kind === 'task') && ref && target?.has_plan && (
            <Button plain key="plan" hotkey="p" label="plan" onPress={() => p.onPlan(ref)} />
          )}
          <Button plain key="reload" hotkey="r" label="reload" onPress={p.onReload} />
          <Button plain key="close" role="dismiss" hotkey="q" label="close" onPress={p.onClose} />
        </Box>
        {p.readAt > 0 && <Text color={REDOX.subtle}>read {clockTime(p.readAt)}</Text>}
      </Box>
    </Group>
  )
}

function Warnings({ elements, width, warnings }: Pick<ViewProps, 'elements' | 'width'> & { warnings: string[] }) {
  const { Text } = elements
  if (warnings.length === 0) return null
  return (
    <Group elements={elements} width={width} color={REDOX.warn} title="Warnings">
      {warnings.map(w => <Text wrap="wrap">{w}</Text>)}
    </Group>
  )
}
```

### Screens

Names lead, IDs are dimmed. A status is a mark and a color, never color alone.
The first nine tasks get a digit; Tab reaches the rest. An external ref is listed
only when it fits whole; the task screen has every one.

```tsx tangle:~/.claude/plugins/casefile/hooks/view.tsx
function TaskRow(p: ViewProps & { task: Task; digit: string | undefined }) {
  const { Box, Text, Button } = p.elements
  const { task } = p
  const { mark, color } = STATUS[task.status]
  const aside = [task.ref, (task.external_ref?.length ?? 0) <= 16 && task.external_ref, task.has_plan && 'plan']
    .filter(Boolean)
    .join(' · ')
  const who = claimant(task, p.me, p.agents, p.now)
  const inner = innerWidth(p.width)
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" justifyContent="space-between">
        <Button plain key={task.ref} {...(p.digit ? { hotkey: p.digit } : {})} onPress={() => p.onTask(task.ref)}>
          <Text color={color}>{mark} </Text>
          <Text dimColor={task.status === 'done'}>{fit(task.title, inner - aside.length - 7)}</Text>
        </Button>
        <Text color={REDOX.subtle}>{aside}</Text>
      </Box>
      {who && <Text color={TONE[who.tone]}>{`     ${fit(who.text, inner - 5)}`}</Text>}
    </Box>
  )
}

function CaseScreen(p: ViewProps & { current: Case }) {
  const { Box, Text } = p.elements
  const { current: c } = p
  const counts = (['active', 'blocked', 'todo', 'done'] as const)
    .filter(s => c.task_counts[s])
    .map(s => `${c.task_counts[s]} ${s}`)
  return (
    <Box flexDirection="column">
      <Group elements={p.elements} width={p.width} color={REDOX.amber} title={c.title} aside={`${c.ref} · ${c.status}`}>
        {c.summary && <Text wrap="wrap">{c.summary}</Text>}
        <Text>{counts.join(' · ') || 'no tasks'} · {c.open_items} open items</Text>
      </Group>
      <Warnings elements={p.elements} width={p.width} warnings={c.warnings} />
      <Group elements={p.elements} width={p.width} color={REDOX.orange} title="Tasks">
        {ordered(c.tasks).map((task, i) => (
          <TaskRow {...p} task={task} digit={i < 9 ? String(i + 1) : undefined} />
        ))}
      </Group>
    </Box>
  )
}

function TaskScreen(p: ViewProps & { current: Case; task: Task }) {
  const { Box, Text } = p.elements
  const { task } = p
  const who = claimant(task, p.me, p.agents, p.now)
  return (
    <Box flexDirection="column">
      <Group elements={p.elements} width={p.width} color={REDOX.amber} title={task.title} aside={`${task.ref} · ${task.status}`}>
        {task.summary && <Text wrap="wrap">{task.summary}</Text>}
        {task.external_ref && <Text wrap="wrap">Ref: {task.external_ref}</Text>}
        {who && <Text wrap="wrap">Claimed by: <Text color={TONE[who.tone]}>{who.text}</Text></Text>}
        {task.workspaces.map(w => (
          <Text wrap="wrap">
            {w.path}{w.branch ? ` [${w.branch}]` : ''}
            <Text color={REDOX.subtle}> {[w.live === 'ok' ? '' : w.live, gitLine(w.git)].filter(Boolean).join(' · ')}</Text>
          </Text>
        ))}
      </Group>
      <Warnings elements={p.elements} width={p.width} warnings={warningsFor(p.current, task.ref)} />
      <Group elements={p.elements} width={p.width} color={REDOX.orange} title="Open next steps and blockers">
        {task.open_items.length === 0 && <Text dimColor>None.</Text>}
        {task.open_items.map(o => (
          <Text wrap="wrap">
            <Text color={o.kind === 'blocker' ? REDOX.red : REDOX.orange}>{o.kind === 'blocker' ? '■' : '→'} </Text>
            {o.content} <Text color={REDOX.subtle}>{o.ref}</Text>
          </Text>
        ))}
      </Group>
    </Box>
  )
}

type ItemProps = { elements: ViewElements; width: number; mark: string; color: string; log: Log; showTask: boolean }

function Item({ elements, width, mark, color, log, showTask }: ItemProps) {
  const { Box, Text } = elements
  const aside = [showTask && logTask(log), log.ref].filter(Boolean).join(' · ')
  return (
    <Box flexDirection="row" justifyContent="space-between">
      <Box flexDirection="row">
        <Text color={color}>{mark} </Text>
        <Box width={Math.max(10, innerWidth(width) - aside.length - 3)}>
          <Text wrap="wrap">{log.content}</Text>
        </Box>
      </Box>
      <Text color={REDOX.subtle}>{aside}</Text>
    </Box>
  )
}

function OverviewScreen(p: ViewProps & { current: Case }) {
  const { Box, Text } = p.elements
  if (!p.digest) return <Text dimColor>Loading…</Text>
  const { blockers, next, decisions, done } = overview(p.current, p.digest)
  const list = (title: string, color: string, mark: string, logs: Log[]) =>
    logs.length > 0 && (
      <Group elements={p.elements} width={p.width} color={color} title={title}>
        {logs.map(log => <Item elements={p.elements} width={p.width} mark={mark} color={color} log={log} showTask />)}
      </Group>
    )
  return (
    <Box flexDirection="column">
      {list('Blockers', REDOX.red, '■', blockers)}
      <Group elements={p.elements} width={p.width} color={REDOX.orange} title="Next steps">
        {next.length === 0 && <Text dimColor>None.</Text>}
        {next.map(({ task, items }) => (
          <Box flexDirection="column">
            <Box flexDirection="row" justifyContent="space-between">
              <Text bold>{fit(task?.title ?? 'Whole case', innerWidth(p.width) - 6)}</Text>
              <Text color={REDOX.subtle}>{task?.ref ?? p.current.ref}</Text>
            </Box>
            {items.map(log => (
              <Item elements={p.elements} width={p.width} mark="→" color={REDOX.orange} log={log} showTask={false} />
            ))}
          </Box>
        ))}
      </Group>
      {list('Recent decisions', REDOX.amber, '◆', decisions)}
      {list('Recently done', REDOX.teal, '✓', done)}
    </Box>
  )
}

function PlanScreen(p: ViewProps & { current: Case; planRef: string }) {
  const { Box, Text, Markdown } = p.elements
  const owner = p.planRef === p.current.ref ? p.current : p.current.tasks.find(t => t.ref === p.planRef)
  return (
    <Box flexDirection="column">
      <Group elements={p.elements} width={p.width} color={REDOX.amber} title={`Plan: ${owner?.title ?? p.planRef}`} aside={p.planRef}>
        {owner?.plan_updated_at && <Text dimColor>updated {ago(owner.plan_updated_at, p.now)}</Text>}
      </Group>
      <Group elements={p.elements} width={p.width} color={REDOX.orange}>
        {p.plan === null ? <Text dimColor>Loading…</Text> : <Markdown text={planText(p.plan, p.planRef)} />}
      </Group>
    </Box>
  )
}
```

A failed read keeps the last good state on screen and says how old it is.

```tsx tangle:~/.claude/plugins/casefile/hooks/view.tsx
function Body(p: ViewProps) {
  const { Text } = p.elements
  const { current, screen } = p
  if (!current) {
    return p.error ? null : (
      <Group elements={p.elements} width={p.width} color={REDOX.amber}>
        <Text wrap="wrap">No open case for this folder. /casefile:open starts one.</Text>
      </Group>
    )
  }
  if (screen.kind === 'overview') return <OverviewScreen {...p} current={current} />
  if (screen.kind === 'plan') return <PlanScreen {...p} current={current} planRef={screen.ref} />
  const task = screen.kind === 'task' ? current.tasks.find(t => t.ref === screen.ref) : undefined
  return task ? <TaskScreen {...p} current={current} task={task} /> : <CaseScreen {...p} current={current} />
}

export default function View(p: ViewProps) {
  const { Box, Text } = p.elements
  const minutes = Math.floor((p.now - p.readAt) / 60000)
  return (
    <Box flexDirection="column">
      <Focus elements={p.elements} isFocused={p.isFocused} />
      <Keys {...p} />
      {p.error && (
        <Group elements={p.elements} width={p.width} color={REDOX.red} title="casefile failed">
          <Text wrap="wrap">{p.error}</Text>
          {p.current && <Text dimColor>Showing what was read {minutes}m ago.</Text>}
        </Group>
      )}
      <Body {...p} />
    </Box>
  )
}
```

## Hooks

All code that uses `$`, Claude Code's interface for mods, is in this one file:
Claude Code does not follow `$` across an import.

```tsx tangle:~/.claude/plugins/casefile/hooks/register.tsx
import type { EngineInterface, Register } from 'claude-code'

import type { Agent, Case, Digest, Screen } from './model'
import { changedSince, pickCase } from './model'
import View from './view'

const PANE = 'casefile'
const POLL_MS = 15000

let me = ''
let caseRef: string | null = null
let current: Case | null = null
let agents: Agent[] = []
let plan: string | null = null
let digest: Digest | null = null
let error: string | null = null
let readAt = 0
let screen: Screen = { kind: 'case' }
let reading: Promise<void> | null = null
let toldNarrow = false
```

### Read state

```tsx tangle:~/.claude/plugins/casefile/hooks/register.tsx
/** stdout of the plugin's own CLI, acting as this session. */
async function casefile($: EngineInterface, args: readonly string[]): Promise<string> {
  const ran = await $.process.run([`${$.plugin.root}/bin/casefile`, ...args], {
    env: { CLAUDE_CODE_SESSION_ID: me },
    timeoutMs: 15000,
  })
  if (ran.exitCode !== 0) {
    const [first] = ran.stderr.trim().split('\n')
    throw new Error(first?.replace(/^casefile: /, '') || `exit code ${ran.exitCode}`)
  }
  return ran.stdout
}

async function casefileJson<T>($: EngineInterface, args: readonly string[]): Promise<T> {
  return JSON.parse(await casefile($, ['--json', ...args])) as T
}

/** Extra only: without it, the claim shows when its holder was last active. */
async function readAgents($: EngineInterface): Promise<Agent[]> {
  try {
    const ran = await $.process.run(['claude', 'agents', '--json', '--all'], { timeoutMs: 15000 })
    return ran.exitCode === 0 ? (JSON.parse(ran.stdout) as Agent[]) : []
  } catch {
    return []
  }
}

async function read($: EngineInterface, lookUpCase: boolean): Promise<void> {
  try {
    me = await $.session.id()
    if (lookUpCase || !caseRef) {
      const [here, mine] = await Promise.all([
        casefileJson<{ case: string; case_status: string }[]>($, ['here']),
        casefileJson<{ case_id: number }[]>($, ['task', 'ls', '--mine']),
      ])
      const found = pickCase(here, mine)
      if (found !== caseRef) screen = { kind: 'case' }
      caseRef = found
    }
    const [cases, listed] = await Promise.all([
      caseRef ? casefileJson<Case[]>($, ['status', caseRef]) : Promise.resolve([]),
      readAgents($),
    ])
    current = cases[0] ?? null
    agents = listed
    const on = screen
    if (on.kind === 'plan') {
      const text = await casefile($, ['plan', 'show', on.ref])
      if (screen === on) plan = text // else another screen was opened meanwhile
    }
    if (on.kind === 'overview' && caseRef) {
      digest = await casefileJson<Digest>($, ['resume', caseRef, '--logs', '50'])
    }
    error = null
    readAt = await $.clock.now()
  } catch (err) {
    error = err instanceof Error ? err.message : String(err)
  }
  $.ui.invalidate('ui.render')
}
```

One read at a time: a second one waits for the first, so an older answer never
replaces a newer one.

```tsx tangle:~/.claude/plugins/casefile/hooks/register.tsx
async function refresh($: EngineInterface, lookUpCase = true): Promise<void> {
  while (reading) await reading
  reading = read($, lookUpCase).finally(() => {
    reading = null
  })
  await reading
}
```

### Open and close

```tsx tangle:~/.claude/plugins/casefile/hooks/register.tsx
async function isDrawn($: EngineInterface): Promise<boolean> {
  return (await $.ui.panes()).some(pane => pane.id === PANE && pane.isPlaced)
}

/** After a casefile command: show what it changed, opening the pane for it. */
async function afterCommand($: EngineInterface, startedAt: number): Promise<void> {
  if ((await $.session.surfaces()).length === 0) return
  await refresh($)
  if (!current || !changedSince(current, startedAt) || (await isDrawn($))) return
  const opened = await $.ui.open({ id: PANE, title: 'casefile' })
  if (!opened.isPlaced && !toldNarrow) {
    toldNarrow = true
    $.ui.toast('casefile changed. Widen the terminal, or run /casefile:view to see it.')
  }
}
```

### Register

The skill [below](#the-view-skill) gives the command its name; the hook answers
it before Claude sees it. A name with a colon cannot be registered by a mod.

```tsx tangle:~/.claude/plugins/casefile/hooks/register.tsx
export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    if (e.isInteractive) {
      $.clock.every(POLL_MS, async () => {
        if (!reading && (await isDrawn($))) await refresh($, false)
      })
      // still open after a reload
      if (await isDrawn($)) void refresh($)
    }
    return next(e)
  })

  // the conversation was replaced, and with it the session id
  on('classic.SessionStart', { source: ['clear', 'resume', 'fork'] }, async ($, e, next) => {
    if (await isDrawn($)) void refresh($)
    return next(e)
  })

  on('command.run', { command: 'casefile:view' }, async $ => {
    if (await isDrawn($)) {
      await $.ui.close({ id: PANE })
      return {}
    }
    screen = { kind: 'case' }
    await refresh($)
    const opened = await $.ui.open({ id: PANE, title: 'casefile', focus: true })
    return opened.isPlaced ? {} : { text: `The casefile pane can't be drawn here: ${opened.reason}` }
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if (!/\bcasefile\b/.test(e.command)) return next(e)
    const startedAt = await $.clock.now()
    const ran = await next(e)
    void afterCommand($, startedAt).catch(() => undefined)
    return ran
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const show = (to: Screen) => {
      screen = to
      plan = null
      digest = null
      $.ui.invalidate('ui.render')
      void $.ui.scroll({ in: PANE, to: 'start' }).catch(() => undefined)
    }
    return (
      <View
        elements={$.ui.resolve(e)}
        width={e.props.bodyColumns}
        isFocused={e.props.isFocused}
        screen={screen}
        current={current}
        plan={plan}
        digest={digest}
        error={error}
        readAt={readAt}
        now={await $.clock.now()}
        me={me}
        agents={agents}
        onTask={ref => show({ kind: 'task', ref })}
        onPlan={async ref => {
          show({ kind: 'plan', ref, from: screen.kind === 'task' ? screen.ref : null })
          await refresh($, false)
        }}
        onOverview={async () => {
          show({ kind: 'overview' })
          await refresh($, false)
        }}
        onBack={() => show(screen.kind === 'plan' && screen.from ? { kind: 'task', ref: screen.from } : { kind: 'case' })}
        onReload={() => refresh($)}
        onClose={() => $.ui.close({ id: PANE })}
      />
    )
  })
}
```

## The view skill

Makes `/casefile:view` exist. Claude reads it only where mods are turned off,
since the hook otherwise answers first.

```markdown tangle:~/.claude/plugins/casefile/skills/view/SKILL.md
---
name: view
description: Open or close the casefile pane beside the transcript (current case, tasks, who works on them, plans). MANUAL ONLY - the user types /casefile:view.
disable-model-invocation: true
---

# casefile pane

The pane did not open: Claude Code answers this command itself when the plugin's
mod is loaded. Tell the user that mods are off or failed to load in this session
(`/plugin` shows errors; `disableAllHooks` and `--safe-mode` turn mods off), and
offer `/casefile:status` instead. Do nothing else.
```
