import type { Case, Digest, Task } from './model'

export function task(fields: Partial<Task>): Task {
  return {
    ref: 'T1', title: 'Backend', status: 'todo', summary: '', external_ref: null,
    claimed_by: null, claimed_at: null, has_plan: false, plan_updated_at: null,
    holder: null, open_items: [], workspaces: [], ...fields,
  }
}

/** T1 done, T2 claimed by `me` with a plan, T3 claimed by `other`. */
export function aCase(fields: Partial<Case> = {}): Case {
  return {
    ref: 'C1', title: 'Auth migration', status: 'open', summary: 'Move to OIDC',
    updated_at: '2026-01-01 12:00:00', has_plan: false, plan_updated_at: null,
    task_counts: { done: 1, active: 2 }, open_items: 1,
    warnings: ['W2 (T2) 2 uncommitted'],
    tasks: [
      task({ ref: 'T1', title: 'Backend', status: 'done' }),
      task({
        ref: 'T2', title: 'Frontend', status: 'active', has_plan: true,
        claimed_by: 'me', claimed_at: '2026-01-01 11:00:00',
        holder: { session: 'me', continued_in: null, last_active: null },
        open_items: [{ ref: 'L4', kind: 'next', content: 'Wire the login form' }],
      }),
      task({
        ref: 'T3', title: 'Infra', status: 'active',
        claimed_by: 'old', claimed_at: '2026-01-01 10:00:00',
        holder: { session: 'other', continued_in: 'other', last_active: '2026-01-01 11:57:00' },
      }),
    ],
    ...fields,
  }
}

/** Open: one step on the case, one on T2, a blocker on T3. Seven decisions. */
export function aDigest(): Digest {
  const log = (n: number, task_id: number | null, kind: string, content: string) =>
    ({ ref: `L${n}`, task_id, kind, content })
  const open = [
    log(4, 2, 'next', 'Wire the login form'),
    log(5, null, 'next', 'Tell the team'),
    log(6, 3, 'blocker', 'No DNS access'),
  ]
  return {
    open_items: open,
    recent_logs: [
      ...open,
      ...[11, 12, 13, 14, 15, 16, 17].map(n => log(n, null, 'decision', `Decision ${n}`)),
      log(18, 1, 'done', 'Backend shipped'),
    ],
  }
}
