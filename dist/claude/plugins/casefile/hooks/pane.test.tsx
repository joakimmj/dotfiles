import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { aCase, aDigest } from './fixture'
import type { Case } from './model'

const NOW = Date.parse('2026-01-01T12:00:00Z')

const PANE = {
  plugin: 'casefile',
  component: 'Pane',
  requestId: 'casefile',
  props: {
    title: 'casefile',
    isFocused: true,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

type World = {
  current: Case | null
  fails: string | null
  isOpen: boolean
  isWide: boolean
  hasSurface: boolean
  opens: { focus?: true }[]
  runs: string[]
  toasts: string[]
  clock: ReturnType<typeof mock.clock>
}

function world(on: Parameters<TestBody>[1]): World {
  const w: World = {
    current: aCase(), fails: null, isOpen: false, isWide: true, hasSurface: true,
    opens: [], runs: [], toasts: [], clock: mock.clock(on, { now: NOW }),
  }
  const ran = (stdout: string) => ({
    value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  })
  on('process.run', ($, e) => {
    const line = e.argv.slice(1).join(' ')
    if (e.argv[0] === 'claude') return ran('[{"sessionId":"other","name":"infra","status":"busy"}]')
    w.runs.push(`${e.init?.env?.CLAUDE_CODE_SESSION_ID}: ${line}`)
    if (w.fails) {
      return { value: { exitCode: 1, stdout: '', stderr: w.fails, isStdoutTruncated: false, isStderrTruncated: false } }
    }
    if (line === '--json here') return ran(JSON.stringify(w.current ? [{ case: 'C1', case_status: 'open' }] : []))
    if (line === '--json status C1') return ran(JSON.stringify([w.current]))
    if (line === '--json resume C1 --logs 50') return ran(JSON.stringify(aDigest()))
    if (line === 'plan show T2') return ran('# The plan\n\nStep one.')
    return ran('[]')
  })
  on('session.id', () => ({ value: 'me' }))
  on('session.surfaces', () => ({ value: w.hasSurface ? ['terminal'] : [] }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))
  on('ui.panes', () => ({
    value: w.isOpen ? [{ id: 'casefile', title: 'casefile', isShown: true, isFocused: false, isPlaced: true }] : [],
  }))
  on('ui.open', ($, e) => {
    w.opens.push(e.focus ? { focus: true } : {})
    w.isOpen = w.isWide
    return { value: w.isWide ? { isPlaced: true } : { isPlaced: false, reason: 'too narrow' } }
  })
  on('ui.close', () => {
    w.isOpen = false
    return { value: undefined }
  })
  on('ui.scroll', () => ({}))
  on('ui.toast', ($, e) => {
    w.toasts.push(e.text)
    return { value: undefined }
  })
  return w
}

const VIEW = {
  command: 'casefile:view',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: true, columns: 160 },
} as const

const START = { cwd: '/work', surface: 'terminal', isInteractive: true } as const

test('the command opens the pane with the keyboard, then closes it', async ($, on) => {
  const w = world(on)
  expect(await $.command.run(VIEW)).toEqual({})
  expect(w.opens).toEqual([{ focus: true }])
  expect(w.runs).toContain('me: --json status C1')
  await $.command.run(VIEW)
  expect(w.isOpen).toBe(false)
})

test('where nothing can be drawn, the command says why', async ($, on) => {
  const w = world(on)
  w.isWide = false
  const answer = await $.command.run(VIEW)
  expect(answer.text).toBe("The casefile pane can't be drawn here: too narrow")
})

test('the case screen, on every surface', async ($, on) => {
  world(on)
  await $.command.run(VIEW)
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    for (const text of [/Auth migration/, /C1 · open/, /2 uncommitted/, /Frontend/, /this session/, /infra · working/]) {
      expect(await ui.find({ type: 'Text', text })).toBeDefined()
    }
    await ui.unmount()
  }
})

test('the focus line follows the keyboard', async ($, on) => {
  world(on)
  await $.command.run(VIEW)
  const focused = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await focused.find({ type: 'Text', text: '● focused' })).toBeDefined()
  await focused.unmount()
  const not = await $.ui.mount({ ...PANE, surface: 'terminal', props: { ...PANE.props, isFocused: false } })
  expect(await not.find({ type: 'Text', text: /unfocused.*ctrl\+x tab/ })).toBeDefined()
  await not.unmount()
})

test('a task, its plan, and back again', async ($, on) => {
  const w = world(on)
  await $.command.run(VIEW)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ key: 'T2' }))?.props.hotkey).toBe('1')
  expect(await ui.find({ key: 'plan' })).toBe(undefined)
  await ui.press({ key: 'T2' })
  expect(await ui.find({ type: 'Text', text: /Wire the login form/ })).toBeDefined()
  await ui.press({ key: 'plan' })
  expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('# The plan\n\nStep one.')
  expect(w.runs).toContain('me: plan show T2')
  await ui.press({ key: 'back' })
  expect(await ui.find({ type: 'Text', text: /Wire the login form/ })).toBeDefined()
  await ui.press({ key: 'back' })
  expect(await ui.find({ key: 'T3' })).toBeDefined()
  await ui.unmount()
})

test('the overview, on every surface, read only while it is open', async ($, on) => {
  const w = world(on)
  await $.command.run(VIEW)
  expect(w.runs.some(r => r.includes('resume'))).toBe(false)
  const first = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await first.press({ key: 'overview' })
  await first.unmount()
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    for (const text of ['Whole case', 'Tell the team', 'Wire the login form', 'No DNS access', 'T3 · L6', 'Decision 17', 'Backend shipped']) {
      expect(await ui.find({ type: 'Text', text })).toBeDefined()
    }
    await ui.unmount()
  }
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'back' })
  expect(await ui.find({ key: 'T2' })).toBeDefined()
  w.runs.length = 0
  await ui.press({ key: 'reload' })
  expect(w.runs.some(r => r.includes('resume'))).toBe(false)
  await ui.unmount()
})

test('the task list shows an external ref only when it fits', async ($, on) => {
  const w = world(on)
  const [t1, t2] = aCase().tasks
  w.current = aCase({ tasks: [{ ...t1!, external_ref: 'PROJ-42' }, { ...t2!, external_ref: 'docs/a/long/path.md §21' }] })
  await $.command.run(VIEW)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: 'T1 · PROJ-42' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'T2 · plan' })).toBeDefined()
  await ui.press({ key: 'T2' })
  expect(await ui.find({ type: 'Text', text: /docs\/a\/long\/path\.md §21/ })).toBeDefined()
  await ui.unmount()
})

test('no case, and a failing CLI', async ($, on) => {
  const w = world(on)
  w.current = null
  await $.command.run(VIEW)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /No open case/ })).toBeDefined()
  w.current = aCase()
  await ui.press({ key: 'reload' })
  expect(await ui.find({ key: 'T2' })).toBeDefined()
  w.fails = 'casefile: database is locked\nmore'
  await ui.press({ key: 'reload' })
  expect(await ui.find({ type: 'Text', text: 'database is locked' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Showing what was read 0m ago/ })).toBeDefined()
  expect(await ui.find({ key: 'T2' })).toBeDefined()
  await ui.unmount()
})

test('a reload shows when it read, also when nothing changed', async ($, on) => {
  const w = world(on)
  await $.command.run(VIEW)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^read \d\d:00:00$/ })).toBeDefined()
  await w.clock.advance(7000)
  await ui.press({ key: 'reload' })
  expect(await ui.find({ type: 'Text', text: /^read \d\d:00:07$/ })).toBeDefined()
  await ui.unmount()
})

test('it polls only while it is open', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  await w.clock.advance(60000)
  expect(w.runs).toEqual([])
  await $.command.run(VIEW)
  w.runs.length = 0
  await w.clock.advance(15000)
  expect(w.runs).toEqual(['me: --json status C1'])
})

test('a change opens it without the keyboard, also after a close; a read does not', async ($, on) => {
  const w = world(on)
  const bash = async (command: string) => {
    await $.tool.call({ tool: 'Bash', command })
    await w.clock.settle()
  }
  await w.clock.advance(5000)
  await bash('casefile status')
  expect(w.opens).toEqual([])
  expect(w.runs.length > 0).toBe(true)
  w.current = aCase({ updated_at: '2026-01-01 12:00:05' })
  await bash('casefile log T2 -k next "x"')
  expect(w.opens).toEqual([{}])
  w.isOpen = false
  await bash('casefile log T2 -k next "y"')
  expect(w.opens).toEqual([{}, {}])
  w.runs.length = 0
  await bash('git status')
  expect(w.runs).toEqual([])
})

test('too narrow for opening by itself: told once', async ($, on) => {
  const w = world(on)
  w.isWide = false
  for (const n of [1, 2]) {
    await $.tool.call({ tool: 'Bash', command: `casefile log T2 "${n}"` })
    await w.clock.settle()
  }
  expect(w.opens.length).toBe(2)
  expect(w.toasts.length).toBe(1)
})

test('nothing happens where nothing draws', async ($, on) => {
  const w = world(on)
  w.hasSurface = false
  await $.session.start({ ...START, surface: null, isInteractive: false })
  await $.tool.call({ tool: 'Bash', command: 'casefile log T2 "x"' })
  await w.clock.advance(60000)
  expect(w.runs).toEqual([])
  expect(w.opens).toEqual([])
})
