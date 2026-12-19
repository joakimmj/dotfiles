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
