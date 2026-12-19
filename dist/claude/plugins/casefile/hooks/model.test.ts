import { expect, test } from 'claude-code/testing'

import { aCase, aDigest, task } from './fixture'
import { ago, changedSince, claimant, fit, gitLine, ordered, overview, pickCase, planText, warningsFor } from './model'

const NOW = Date.parse('2026-01-01T12:00:00Z')

test('the folder picks the case, claims settle a tie or stand in', () => {
  const here = (ref: string, status = 'open') => ({ case: ref, case_status: status })
  expect(pickCase([here('C2'), here('C1')], [])).toBe('C2')
  expect(pickCase([here('C2'), here('C1')], [{ case_id: 1 }])).toBe('C1')
  expect(pickCase([here('C2', 'closed'), here('C1', 'paused')], [])).toBe('C1')
  expect(pickCase([here('C2', 'closed')], [{ case_id: 3 }])).toBe('C3')
  expect(pickCase([here('C2')], [{ case_id: 3 }])).toBe('C2')
  expect(pickCase([], [])).toBe(null)
})

test('the claimant line says what the holder is doing', () => {
  const t3 = aCase().tasks[2]!
  const line = (agent: object | null) =>
    claimant(t3, 'me', agent ? [{ sessionId: 'other', name: 'infra', ...agent }] : [], NOW)?.text
  expect(line({ status: 'busy' })).toBe('infra · working')
  expect(line({ status: 'idle' })).toBe('infra · idle')
  expect(line({ status: 'waiting', waitingFor: 'permission prompt' })).toBe('infra · waiting: permission prompt')
  expect(line({ state: 'stopped' })).toBe('infra · not running · last active 3m ago')
  expect(line(null)).toBe('session other · last active 3m ago')
  expect(claimant(t3, 'other', [], NOW)?.text).toBe('this session')
  expect(claimant(task({}), 'me', [], NOW)).toBe(null)
})

test('a live run wins over an ended one of the same conversation', () => {
  const rows = [{ sessionId: 'other', name: 'infra' }, { sessionId: 'other', name: 'infra', status: 'idle' }]
  expect(claimant(aCase().tasks[2]!, 'me', rows, NOW)?.text).toBe('infra · idle')
})

test('a missing transcript leaves the activity unknown', () => {
  const t = task({
    claimed_by: 'gone', claimed_at: '2025-12-30 12:00:00',
    holder: { session: 'gone', continued_in: null, last_active: null },
  })
  expect(claimant(t, 'me', [], NOW)?.text).toBe('session gone · claimed 2d ago, activity unknown')
})

test('ages', () => {
  expect(ago('2026-01-01 11:59:30', NOW)).toBe('0m ago')
  expect(ago('2026-01-01 09:00:00', NOW)).toBe('3h ago')
  expect(ago('2025-12-29 12:00:00', NOW)).toBe('3d ago')
})

test('a change is an update in the second the command started, or later', () => {
  const c = aCase()
  expect(changedSince(c, NOW + 900)).toBe(true)
  expect(changedSince(c, NOW + 1000)).toBe(false)
})

test('unfinished tasks come first; warnings belong to their task', () => {
  const c = aCase({ warnings: ['T2 Frontend: active', 'W1 (T2) dirty', 'T21 Other: active', 'stale'] })
  expect(ordered(c.tasks).map(t => t.ref)).toEqual(['T2', 'T3', 'T1'])
  expect(warningsFor(c, 'T2')).toEqual(['T2 Frontend: active', 'W1 (T2) dirty'])
})

test('the overview groups open items and keeps the newest results', () => {
  const o = overview(aCase(), aDigest())
  expect(o.blockers.map(l => l.ref)).toEqual(['L6'])
  expect(o.next.map(g => [g.task?.ref ?? null, g.items.map(l => l.ref)])).toEqual([[null, ['L5']], ['T2', ['L4']]])
  expect(o.decisions.map(l => l.ref)).toEqual(['L17', 'L16', 'L15', 'L14', 'L13'])
  expect(o.done.map(l => l.ref)).toEqual(['L18'])
})

test('text is cut and cleaned', () => {
  expect(fit('a\nb  c', 10)).toBe('a b c')
  expect(fit('abcdef', 4)).toBe('abc…')
  expect(planText('a\r\nb\u001b[0m\tc', 'T1')).toBe('a\nb[0m\tc')
  const long = planText('x'.repeat(90000), 'T1')
  expect(long.length < 81000).toBe(true)
  expect(long.endsWith('`casefile plan show T1`')).toBe(true)
})

test('git state', () => {
  expect(gitLine(null)).toBe('')
  expect(gitLine({ dirty: 0, upstream: true, ahead: 0, behind: 0 })).toBe('clean')
  expect(gitLine({ dirty: 2, upstream: false, ahead: null, behind: null })).toBe('2 uncommitted · no upstream')
  expect(gitLine({ dirty: 0, upstream: true, ahead: 1, behind: 3 })).toBe('clean · ↑1 unpushed · ↓3 behind')
})
