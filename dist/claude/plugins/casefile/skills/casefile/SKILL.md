---
name: casefile
description: >-
  Durable case memory shared by Claude Code sessions (SQLite CLI `casefile`).
  Use when the user asks to log/note/record something in the casefile, look up
  earlier work ("what did we decide about X", "where did I leave off"), list
  cases/tasks, add a task, claim or release a task, store or read a plan, or
  register a folder/repo on a task. For opening, resuming, checkpointing or
  closing a case the user runs /casefile:open, /casefile:resume,
  /casefile:checkpoint, /casefile:close.
---

# casefile

CLI: `casefile` (on PATH while the plugin is enabled). Add `--json` before the
subcommand for machine-readable output. Exit codes: 0 ok, 1 refused / not found
/ blocked, 2 usage error.

## Model

* Case `C<n>` — one matter spanning many Claude Code sessions, folders and
  machines; holds tasks, a goal (summary) and an optional plan.
* Task `T<n>` — status `todo|active|blocked|done`; optional external ref
  (`--ref`, e.g. a ticket key); a claim says which Claude Code session works on
  it. `todo` and `done` are always unclaimed (closing clears the claim).
* Workspace `W<n>` — folder/repo/worktree a task touches (git remote, branch,
  host, worktree main checkout detected automatically).
* Log `L<n>` — one line on a case or task. Kinds: `note`, `decision`,
  `blocker`, `next`, `done`, `ref`. Open `next`/`blocker` items show first on
  resume until resolved or their task is `done`. Each line records the Claude
  Code session id, host and cwd automatically.
* Plan — optional markdown on a case or task, current version only.

## Commands

~~~text
casefile case new TITLE [--summary S] [--task T | --no-task] [--ref R] [--ws PATH]...
casefile case ls [--status S | --all]      casefile case show C<n>
casefile case set C<n> [--title|--status|--summary|--share/--no-share]
casefile task add C<n> TITLE [--status S] [--summary S] [--ref R]
casefile task ls [C<n>] [--status S | --all] [--mine]   # --mine: claimed by this session
casefile task set|edit T<n> [--title|--status|--summary|--ref R] [--force]   # --ref "" clears
casefile task claim T<n> [--force]       # take an unclaimed task for this session
casefile task release T<n> [--force]     # hand back → todo
casefile plan set C<n>|T<n> [--file F] [--note N]   # plan from stdin (heredoc) or file
casefile plan show C<n>|T<n>               # plan verbatim; exit 1 if none
casefile plan clear C<n>|T<n> [--note N]
casefile ws add T<n> [PATH=cwd] [--note N]  casefile ws ls T<n>   casefile ws rm W<n>
casefile log C<n>|T<n> [-k KIND] [-t TOPIC] [-r L<n>[,L<n>]] CONTENT...
casefile resolve L<n>... [--by L<n>]        casefile log-rm L<n>
casefile move L<n>... --to T<n>|C<n>        # carry items to another task/case
casefile search QUERY [--case C<n>] [--limit N]   # FTS5; words ANDed; prefix*
casefile here [PATH]                        # cases/tasks registered for cwd
casefile resume C<n>|T<n> [--logs N]        # markdown context bundle
casefile claude C<n>|T<n> [--last]          # Claude Code sessions + resume command
casefile status [C<n>|T<n>] [--all]         # overview + drift warnings
casefile path                               # database file in use
casefile close C<n>|T<n> [--dry-run] [--force] [--summary S]
~~~

## Talking to the user

IDs are for commands, not for people. In replies name things and put the ID in
brackets: "the formatting task (T2)", "the open item about pushing the branch".
Mention log IDs only when the user has to act on one. The user may describe
things in words ("move the formatting item to the new task"); map them to IDs
yourself. CLI output already prints titles/content next to IDs.

## Writing good log lines

* One fact per line, self-contained: a future session reads it with no context.
  Name files, commands, PR/issue numbers, branch names.
* Pick the kind: `decision` (what + why), `next` (concrete action), `blocker`
  (what is waiting on whom), `done` (outcome), `ref` (link/path), else `note`.
* Use `-t` for a short topic (`auth`, `ci`, `db-schema`) to group lines.
* Log on the task when it is task-specific, on the case when it spans tasks.
* Never log secrets, tokens or credentials.
* When an open `next`/`blocker` is handled, log the outcome with
  `-k done -r L<n>` so the item closes and points at what closed it. Use bare
  `casefile resolve L<n>` only for items dropped without an outcome.

## Tasks

* Adding a second task while T1 still carries the case title → suggest a more
  specific title for T1 (`casefile task set T1 --title …`) and ask.
* While a case has one task its plan lives on the case. When it grows and the
  case plan was really T1's, offer to move it:
  `casefile plan show C1 | casefile plan set T1 --note "moved from C1"`, then a
  new overall plan on C1 (or `casefile plan clear C1`). Ask first.

## Plans

* Write or update with a heredoc, so the text needs no escaping:
  `casefile plan set C<n> --note "<why it changed>" <<'EOF'` … `EOF`.
* Read with `casefile plan show` only when about to act on the plan; `resume`
  and `status` only say whether one exists.
* The user reads plans in their own terminal (`casefile plan show <id>`); do
  not paste plan text into the conversation unless asked.

## Claimed tasks of other sessions

A task claimed by another Claude Code session is that session's work. You may
add to it — `casefile log T<n> …` (stderr notes the holder), move items onto
it — but changing it (`task set`, release, resolving or moving off its items,
its plan, removing its workspace or log lines) is refused. Pass `--force` only
when the user confirms; it is logged on the task. This conversation's own claims
follow it automatically when it moves to the background.

## Background sessions

A session launched to work on one task:
1. `casefile task claim T<n>` before any work. Non-zero exit → stop and report
   who holds it; never `--force` without the user's say-so.
2. Work, logging to `T<n>`.
3. Done → `casefile close T<n>` (or log state). Handing back unfinished →
   `casefile task release T<n>`.

If no case/task is known in this conversation, run `casefile here` and
`casefile case ls`, and ask the user which one to use instead of guessing.
