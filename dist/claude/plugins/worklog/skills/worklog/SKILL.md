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

* Session `S<n>` — one piece of work; holds tasks. `share_context` → tasks see
  each other's logs on resume.
* Task `T<n>` — status `todo|active|blocked|done`; has workspaces.
* Workspace `W<n>` — folder/repo/worktree a task touches (git remote + branch
  detected automatically).
* Log `L<n>` — one line on a session or task. Kinds: `note`, `decision`,
  `blocker`, `next`, `done`, `ref`. Open `next`/`blocker` items show first on
  resume until `resolve`d or their task is `done`.

## Commands

~~~text
wl session new TITLE [--share] [--summary S]
wl session ls [--status S | --all]       wl session show S<n>
wl session set S<n> [--title|--status|--summary|--share/--no-share]
wl task add S<n> TITLE [--status S] [--summary S]
wl task ls [S<n>] [--status S | --all]
wl task set T<n> [--title|--status|--summary]
wl ws add T<n> [PATH=cwd] [--note N]     wl ws ls T<n>     wl ws rm W<n>
wl log S<n>|T<n> [-k KIND] [-t TOPIC] CONTENT...   (or content on stdin)
wl resolve L<n>...                       wl log-rm L<n>
wl search QUERY [--session S<n>] [--limit N]   # FTS5; words ANDed; prefix*
wl here [PATH]                           # sessions/tasks registered for cwd
wl resume S<n>|T<n> [--logs N]           # markdown context bundle
~~~

## Writing good log lines

* One fact per line, self-contained: a future session reads it with no context.
  Name files, commands, PR/issue numbers, branch names.
* Pick the kind: `decision` (what + why), `next` (concrete action), `blocker`
  (what is waiting on whom), `done` (outcome), `ref` (link/path), else `note`.
* Use `-t` for a short topic (`auth`, `ci`, `db-schema`) to group lines.
* Log on the task when it is task-specific, on the session when it spans tasks.
* Never log secrets, tokens or credentials.
* When an open `next`/`blocker` is handled, `wl resolve` it.

If no session/task is known in this conversation, run `wl here` and
`wl session ls`, and ask the user which one to use instead of guessing.
