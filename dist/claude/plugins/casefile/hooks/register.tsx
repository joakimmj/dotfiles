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


async function refresh($: EngineInterface, lookUpCase = true): Promise<void> {
  while (reading) await reading
  reading = read($, lookUpCase).finally(() => {
    reading = null
  })
  await reading
}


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
