---
name: worklog
description: >-
  Durable work memory across Claude sessions (SQLite CLI). Use when the user asks
  to log/note/record something to the worklog, look up earlier work ("what did we
  decide about X", "find where I left off"), list sessions/tasks, or register a
  folder/repo on a task. For starting, resuming or checkpointing a session the
  user runs /worklog:start, /worklog:resume, /worklog:checkpoint.
---

# worklog

CLI: `python3 "${CLAUDE_SKILL_DIR}/../../bin/worklog"` — written `wl` below.
Add `--json` before the subcommand for machine-readable output.

## Model

* Session `S<n>` — one piece of work; holds tasks. `share_context` → `resume
  T<n>` also shows sibling tasks' logs.
* Task `T<n>` — status `todo|active|blocked|done`; has workspaces.
* Workspace `W<n>` — folder/repo/worktree a task touches (git remote, branch,
  host, worktree main checkout detected automatically).
* Log `L<n>` — one line on a session or task. Kinds: `note`, `decision`,
  `blocker`, `next`, `done`, `ref`. Open `next`/`blocker` items show first on
  resume until resolved or their task is `done`. Each line records the Claude
  session id, host and cwd automatically.

## Commands

~~~text
wl session new TITLE [--share] [--summary S]
wl session ls [--status S | --all]       wl session show S<n>
wl session set S<n> [--title|--status|--summary|--share/--no-share] [--force]
wl task add S<n> TITLE [--status S] [--summary S]
wl task ls [S<n>] [--status S | --all]
wl task set T<n> [--title|--status|--summary] [--force]
wl ws add T<n> [PATH=cwd] [--note N]     wl ws ls T<n>     wl ws rm W<n>
wl log S<n>|T<n> [-k KIND] [-t TOPIC] [-r L<n>[,L<n>]] CONTENT...
                                         # content may come on stdin; -r closes items
wl resolve L<n>... [--by L<n>]           wl log-rm L<n>
wl search QUERY [--session S<n>] [--limit N]   # FTS5; words ANDed; prefix*
wl here [PATH]                           # sessions/tasks registered for cwd
wl resume S<n>|T<n> [--logs N]           # markdown context bundle
wl claude S<n>|T<n> [--last]             # Claude sessions + `claude --resume` cmd
wl status [S<n>|T<n>] [--all] [--stale-days N] # overview + drift warnings
wl finish S<n>|T<n> [--dry-run] [--force] [--summary S]  # guarded done
wl move L<n>... --to T<n>|S<n>           # carry items to another task/session
~~~

## Writing good log lines

* One fact per line, self-contained: a future session reads it with no context.
  Name files, commands, PR/issue numbers, branch names.
* Pick the kind: `decision` (what + why), `next` (concrete action), `blocker`
  (what is waiting on whom), `done` (outcome), `ref` (link/path), else `note`.
* Use `-t` for a short topic (`auth`, `ci`, `db-schema`) to group lines.
* Log on the task when it is task-specific, on the session when it spans tasks.
* Never log secrets, tokens or credentials.
* When an open `next`/`blocker` is handled, log the outcome with
  `-k done -r L<n>` so the item closes and points at what closed it. Use bare
  `wl resolve L<n>` only for items dropped without an outcome.

If no session/task is known in this conversation, run `wl here` and
`wl session ls`, and ask the user which one to use instead of guessing.
