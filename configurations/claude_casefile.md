---
created: 2026-12-14
tool: claude
tags: [ai, plugin, casefile, sqlite]
---
<!-- SYNAPSES -->
- **up:** [claude_config](claude_config.md)
- **down:** [claude_casefile_test](claude_casefile_test.md), [claude_casefile_view](claude_casefile_view.md)
***
<!-- /SYNAPSES -->

# Claude plugin: casefile

<!-- TOC -->
- [Model](#model)
- [Install](#install)
- [Usage](#usage)
- [Using casefile from another plugin](#using-casefile-from-another-plugin)
- [Plugin manifest](#plugin-manifest)
- [CLI](#cli)
  - [Database](#database)
    - [Table: cases](#table-cases)
    - [Table: tasks](#table-tasks)
    - [Table: workspaces](#table-workspaces)
    - [Table: logs](#table-logs)
    - [Triggers: updated_at](#triggers-updated_at)
    - [Search index](#search-index)
  - [Connections and transactions](#connections-and-transactions)
  - [IDs and labels](#ids-and-labels)
  - [Input and output](#input-and-output)
  - [Claims](#claims)
  - [Cases](#cases)
  - [Tasks](#tasks)
  - [Plans](#plans)
  - [Workspaces](#workspaces)
  - [Logs](#logs)
  - [Search](#search)
  - [Status overview](#status-overview)
  - [Close a task or case](#close-a-task-or-case)
  - [Claude Code sessions](#claude-code-sessions)
  - [Resume a case](#resume-a-case)
  - [Command line](#command-line)
- [Skills](#skills)
  - [Reference skill](#reference-skill)
  - [Open](#open)
  - [Resume](#resume)
  - [Status](#status)
  - [Checkpoint](#checkpoint)
  - [Close](#close)
<!-- /TOC -->

Durable, searchable memory for one ongoing matter — a **case** — that spans
many Claude Code sessions, folders and machines. A single-file Python CLI
(stdlib only) over SQLite + FTS5, plus skills that drive it and a
[pane](claude_casefile_view.md) that shows the current case. Nothing is captured
by hooks: a case holds what was explicitly written, so a fresh session (or a
background session working on one task) picks up exactly where another stopped.

## Model

```text
case       C<n>  one matter: title, status, goal (summary), optional plan
 └─ task   T<n>  unit of work: status, external ref, claim, optional plan
     └─ workspace W<n>  folder / repo / worktree the task touches
log        L<n>  one fact on a case, optionally on one of its tasks
```

* **Case** — open, paused, closed or archived. Often has a single task, shown
  as one `C1/T1` line.
* **Task** — todo, active, blocked or done. A [claim](#claims) says which Claude
  Code session works on it; others may add to it but not change it.
* **Log** — note, decision, blocker, next, done or ref. Open `next` and
  `blocker` items show first on resume, and block closing until
  [resolved](#logs).
* **[Plan](#plans)** — current version only, never printed unless asked for.
* **[Close](#close-a-task-or-case)** — refuses while open items, unfinished
  tasks or unsaved git work would be lost.

## Install

From the `joakimmj` marketplace (see [claude_config](claude_config.md)):

* `/plugin install casefile@joakimmj`

Bump `version` in the [plugin manifest](#plugin-manifest) on every change, then
`/plugin marketplace update joakimmj` and `/plugin update casefile@joakimmj`.
`make claude` marks `bin/*` executable, since the skills call `casefile` from
PATH.

## Usage

```text
/casefile:open <title>           # case + first task (claimed) + cwd, one step
/casefile:resume [C<n>|T<n>|text] # load context into a fresh Claude Code session
/casefile:checkpoint [T<n>]      # distil this conversation into log lines
/casefile:status [C<n>|T<n>]     # overview + warnings (also model-invocable)
/casefile:close [C<n>|T<n>]      # settle open items, then close
/casefile:view                   # open or close the pane: case, tasks, plans
```

Outside Claude Code, run the CLI directly:

```sh
alias casefile='~/dev/dotfiles/dist/claude/plugins/casefile/bin/casefile'
casefile case new "Fix login bug" --ref PROJ-42   # C1 + T1 (unclaimed: no session id) + cwd
casefile log T1 -k next -t api "Wire refresh endpoint"
casefile log T1 -k done -r L1 "Refresh endpoint wired (PR #41)"
casefile search "refresh*"
casefile plan show C1 | less          # read a plan yourself, outside the agent
casefile status
casefile close C1
eval "$(casefile claude C1 --last)"   # reopen the last Claude Code session of C1
```

## Using casefile from another plugin

A workflow plugin can build on casefile. Both mechanisms below come from Claude
Code's internals (2.1.347), not its documentation, so re-check them after
Claude Code updates (`command -v casefile && casefile --version` inside a
session).

* **Dependency** — in the other plugin's `plugin.json`:
  `"dependencies": ["casefile@joakimmj"]` ("Plugins that must be enabled for
  this plugin to function"; a bare name resolves in the declaring plugin's own
  marketplace, so a plugin from another marketplace needs the full id). Claude
  Code installs it along. If it is not resolved: `/plugin marketplace add
  joakimmj/dotfiles` and `/plugin install casefile@joakimmj` by hand.
* **PATH** — an enabled plugin's `bin/` is on the Bash tool's PATH, so any
  skill, from any plugin, runs `casefile …`.

casefile's own open/resume/checkpoint/close skills are manual-only, so another
plugin cannot invoke them: it drives the **CLI**, which is the stable contract.

| step | command |
|---|---|
| start | `casefile --json case new TITLE --summary S [--ref R] [--ws PATH]...` → `.case.ref`, `.task.ref` |
| take a task | `casefile task claim T<n>` (exit 1 → someone else holds it) |
| my tasks | `casefile --json task ls --mine` (claimed by this session) |
| record | `casefile log T<n> -k KIND -t TOPIC TEXT [-r L<n>]` |
| plan | `casefile plan set C<n>\|T<n> <<'EOF'` … / `casefile plan show …` |
| look | `casefile --json status [C<n>]`, `casefile --json resume C<n>` |
| close | `casefile --json close C<n>\|T<n> --dry-run` → `.ok`, `.blocks`, `.warnings`; then without `--dry-run` |

Coordinator with background workers (worker session ids are unknown up
front, so tasks go through the pool):

1. Coordinator: `casefile --json task add C<n> "<title>" --ref <TICKET_KEY>`
   → `.ref` (`T5`, todo, unclaimed).
2. Coordinator starts the worker (session named after the ticket) with
   "claim T5 first" in its prompt.
3. Worker: `casefile task claim T5`; exit 1 → someone holds it: stop, report.
4. Coordinator adds work while the worker runs: `casefile log T5 -k next …`
   (allowed on a claimed task). The worker sees it on its next `resume`,
   checkpoint or close — casefile does not notify; tell the worker directly if
   it is urgent.
5. Worker finishes with `casefile close T5`, or hands back with
   `casefile task release T5`.

Exit codes: **0** ok · **1** refused / not found / blocked / `plan show` with
no plan · **2** usage error. `--json` objects carry `ref` (`C1`, `T1`, …) plus
the table columns, without plan text (`has_plan` instead). Tasks in `status` and
`resume` also carry `holder`, null when unclaimed: `session` (the holder's current
id), `continued_in` (that id, if the conversation [moved](#claude-code-sessions)
after claiming) and `last_active` (UTC, null when its transcript is missing).
Breaking changes to commands or JSON bump the minor version.

## Plugin manifest

```json tangle:~/.claude/plugins/casefile/.claude-plugin/plugin.json
{
  "name": "casefile",
  "version": "0.2.0",
  "description": "Durable case/task/workspace/log memory (SQLite + FTS5) shared by Claude Code sessions: resume, plans, task claims.",
  "author": {
    "name": "zero_ir",
    "email": "joakim@myrvoll.dev"
  }
}
```

## CLI

Single file, Python stdlib only (needs SQLite with FTS5 — stock CPython builds
have it). `--json` on any command gives machine-readable output; `--version`
reads the manifest. The blocks below are tangled into that one file, in order.

```python tangle:~/.claude/plugins/casefile/bin/casefile
#!/usr/bin/env python3
"""casefile: durable case/task/workspace/log memory shared by Claude Code sessions."""

import argparse
import contextlib
import json
import os
import re
import socket
import sqlite3
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

CASE_STATUS = ("open", "paused", "closed", "archived")
TASK_STATUS = ("todo", "active", "blocked", "done")
LOG_KINDS = ("note", "decision", "blocker", "next", "done", "ref")
PREFIX = {"case": "C", "task": "T", "log": "L", "workspace": "W"}
```

```python tangle:~/.claude/plugins/casefile/bin/casefile
def version():
    """Plugin version from the manifest next to bin/ (single source of truth)."""
    manifest = Path(__file__).resolve().parent.parent / ".claude-plugin" / "plugin.json"
    try:
        return json.loads(manifest.read_text())["version"]
    except (OSError, ValueError, KeyError):
        return "unknown"
```

### Database

Global, since one case spans repos: `$CASEFILE_DB`, else
`${XDG_DATA_HOME:-~/.local/share}/casefile/casefile.db`. `casefile path`
prints it.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def db_path():
    if os.environ.get("CASEFILE_DB"):
        return Path(os.environ["CASEFILE_DB"]).expanduser()
    base = os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share"
    return Path(base) / "casefile" / "casefile.db"
```

One migration creates everything (`PRAGMA user_version` = 1); later changes
append entries to `MIGRATIONS`. The database guards itself with `CHECK`s,
foreign keys and triggers, so the rules hold whoever writes, CLI or not.
`CASE` is a reserved SQL word, so nothing is named plain `case` — only `cases`
and `case_id`.

```python tangle:~/.claude/plugins/casefile/bin/casefile
MIGRATIONS = [
    """
```

#### Table: cases

`summary` is the goal. `share_context` only affects `resume T<n>`: also show
sibling tasks' logs (`resume C<n>` always shows the whole case).

```sql tangle:~/.claude/plugins/casefile/bin/casefile
    CREATE TABLE cases (
      id              INTEGER PRIMARY KEY,
      title           TEXT NOT NULL,
      status          TEXT NOT NULL DEFAULT 'open'
                      CHECK (status IN ('open', 'paused', 'closed', 'archived')),
      share_context   INTEGER NOT NULL DEFAULT 0,
      summary         TEXT NOT NULL DEFAULT '',
      plan            TEXT,
      plan_updated_at TEXT,
      created_at      TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
    );
```

#### Table: tasks

`summary` says where the task stands. Deleting a case removes its tasks, and
with them their workspaces and logs (`ON DELETE CASCADE`).

`external_ref` is free text (URL, ticket key, issue number), set with `--ref`,
never validated or fetched; searchable. Not named `ref` because `--json` output
uses `ref` for display IDs (`T1`).

The two last `CHECK`s cover [claims](#claims): a `todo` or `done` task has none,
and `claimed_by` and `claimed_at` are set together.

```sql tangle:~/.claude/plugins/casefile/bin/casefile
    CREATE TABLE tasks (
      id              INTEGER PRIMARY KEY,
      case_id         INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      title           TEXT NOT NULL,
      status          TEXT NOT NULL DEFAULT 'todo'
                      CHECK (status IN ('todo', 'active', 'blocked', 'done')),
      summary         TEXT NOT NULL DEFAULT '',
      external_ref    TEXT,
      claimed_by      TEXT,
      claimed_at      TEXT,
      plan            TEXT,
      plan_updated_at TEXT,
      created_at      TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
      CHECK (status NOT IN ('todo', 'done') OR claimed_by IS NULL),
      CHECK ((claimed_by IS NULL) = (claimed_at IS NULL))
    );
    CREATE INDEX tasks_case ON tasks(case_id);
```

#### Table: workspaces

A folder, repo or worktree, once per task and path. `main_path` is the checkout
a worktree belongs to. See [workspaces](#workspaces) for how they are detected.

```sql tangle:~/.claude/plugins/casefile/bin/casefile
    CREATE TABLE workspaces (
      id          INTEGER PRIMARY KEY,
      task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      kind        TEXT NOT NULL CHECK (kind IN ('dir', 'repo', 'worktree')),
      path        TEXT NOT NULL,
      host        TEXT,
      repo_remote TEXT,
      branch      TEXT,
      main_path   TEXT,
      note        TEXT NOT NULL DEFAULT '',
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (task_id, path)
    );
```

#### Table: logs

One fact per row, stamped with the Claude Code session, host and folder it was
written from. `resolved_by` set → closed by that log (`log -r L<n>`, `resolve
--by`); only `resolved_at` → closed directly with `resolve`, no outcome logged.

A log with a `task_id` must carry that task's `case_id`. The CLI derives
`case_id` from the task and never takes it as input; the `logs_case_check_*`
triggers catch anything else.

```sql tangle:~/.claude/plugins/casefile/bin/casefile
    CREATE TABLE logs (
      id             INTEGER PRIMARY KEY,
      case_id        INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      task_id        INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
      kind           TEXT NOT NULL DEFAULT 'note'
                     CHECK (kind IN ('note', 'decision', 'blocker', 'next', 'done', 'ref')),
      topic          TEXT NOT NULL DEFAULT '',
      content        TEXT NOT NULL,
      claude_session TEXT,
      host           TEXT,
      cwd            TEXT,
      resolved_at    TEXT,
      resolved_by    INTEGER REFERENCES logs(id) ON DELETE SET NULL,
      created_at     TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX logs_case ON logs(case_id, created_at);
    CREATE INDEX logs_task ON logs(task_id, created_at);
    CREATE INDEX logs_claude ON logs(claude_session, created_at);
    CREATE TRIGGER logs_case_check_i BEFORE INSERT ON logs
    WHEN new.task_id IS NOT NULL
     AND new.case_id != (SELECT case_id FROM tasks WHERE id = new.task_id)
    BEGIN SELECT RAISE(ABORT, 'log case_id does not match its task'); END;
    CREATE TRIGGER logs_case_check_u BEFORE UPDATE OF case_id, task_id ON logs
    WHEN new.task_id IS NOT NULL
     AND new.case_id != (SELECT case_id FROM tasks WHERE id = new.task_id)
    BEGIN SELECT RAISE(ABORT, 'log case_id does not match its task'); END;
```

#### Triggers: updated_at

`updated_at` of a task and its case moves on any task update, log insert or
update (resolve, move) and workspace add or remove. The CLI never sets it.
`recursive_triggers` is off, so a trigger's own UPDATE does not re-fire it.

```sql tangle:~/.claude/plugins/casefile/bin/casefile
    CREATE TRIGGER cases_touch AFTER UPDATE ON cases
    WHEN new.updated_at = old.updated_at
    BEGIN UPDATE cases SET updated_at = datetime('now') WHERE id = new.id; END;
    CREATE TRIGGER tasks_touch AFTER UPDATE ON tasks
    WHEN new.updated_at = old.updated_at
    BEGIN
      UPDATE tasks SET updated_at = datetime('now') WHERE id = new.id;
      UPDATE cases SET updated_at = datetime('now') WHERE id = new.case_id;
    END;
    CREATE TRIGGER logs_touch AFTER INSERT ON logs
    BEGIN
      UPDATE tasks SET updated_at = datetime('now') WHERE id = new.task_id;
      UPDATE cases SET updated_at = datetime('now') WHERE id = new.case_id;
    END;
    CREATE TRIGGER logs_touch_u AFTER UPDATE ON logs
    BEGIN
      UPDATE tasks SET updated_at = datetime('now') WHERE id IN (old.task_id, new.task_id);
      UPDATE cases SET updated_at = datetime('now') WHERE id IN (old.case_id, new.case_id);
    END;
    CREATE TRIGGER workspaces_touch AFTER INSERT ON workspaces
    BEGIN
      UPDATE tasks SET updated_at = datetime('now') WHERE id = new.task_id;
      UPDATE cases SET updated_at = datetime('now')
      WHERE id = (SELECT case_id FROM tasks WHERE id = new.task_id);
    END;
    CREATE TRIGGER workspaces_touch_d AFTER DELETE ON workspaces
    BEGIN
      UPDATE tasks SET updated_at = datetime('now') WHERE id = old.task_id;
      UPDATE cases SET updated_at = datetime('now')
      WHERE id = (SELECT case_id FROM tasks WHERE id = old.task_id);
    END;
```

#### Search index

`search_fts` is kept in step by triggers, never written by the CLI:

| row | indexed |
|---|---|
| case | title, summary |
| task | title, `external_ref` (own column, weighted like the title), summary |
| log | topic, content; its `case_id` follows `move` |

Plans are not indexed.

```sql tangle:~/.claude/plugins/casefile/bin/casefile
    CREATE VIRTUAL TABLE search_fts USING fts5(
      entity UNINDEXED, ref_id UNINDEXED, case_id UNINDEXED,
      title, topic, external_ref, content, tokenize = 'porter unicode61'
    );
    CREATE TRIGGER cases_ai AFTER INSERT ON cases BEGIN
      INSERT INTO search_fts(entity, ref_id, case_id, title, topic, external_ref, content)
      VALUES ('case', new.id, new.id, new.title, '', '', new.summary);
    END;
    CREATE TRIGGER cases_au AFTER UPDATE OF title, summary ON cases BEGIN
      UPDATE search_fts SET title = new.title, content = new.summary
      WHERE entity = 'case' AND ref_id = new.id;
    END;
    CREATE TRIGGER cases_ad AFTER DELETE ON cases BEGIN
      DELETE FROM search_fts WHERE entity = 'case' AND ref_id = old.id;
    END;
    CREATE TRIGGER tasks_ai AFTER INSERT ON tasks BEGIN
      INSERT INTO search_fts(entity, ref_id, case_id, title, topic, external_ref, content)
      VALUES ('task', new.id, new.case_id, new.title, '',
              coalesce(new.external_ref, ''), new.summary);
    END;
    CREATE TRIGGER tasks_au AFTER UPDATE OF title, summary, external_ref ON tasks BEGIN
      UPDATE search_fts SET title = new.title,
        external_ref = coalesce(new.external_ref, ''), content = new.summary
      WHERE entity = 'task' AND ref_id = new.id;
    END;
    CREATE TRIGGER tasks_ad AFTER DELETE ON tasks BEGIN
      DELETE FROM search_fts WHERE entity = 'task' AND ref_id = old.id;
    END;
    CREATE TRIGGER logs_ai AFTER INSERT ON logs BEGIN
      INSERT INTO search_fts(entity, ref_id, case_id, title, topic, external_ref, content)
      VALUES ('log', new.id, new.case_id, '', new.topic, '', new.content);
    END;
    CREATE TRIGGER logs_au AFTER UPDATE OF topic, content, case_id ON logs BEGIN
      UPDATE search_fts SET topic = new.topic, content = new.content,
        case_id = new.case_id
      WHERE entity = 'log' AND ref_id = new.id;
    END;
    CREATE TRIGGER logs_ad AFTER DELETE ON logs BEGIN
      DELETE FROM search_fts WHERE entity = 'log' AND ref_id = old.id;
    END;
```

```python tangle:~/.claude/plugins/casefile/bin/casefile
    """,
]
```

### Connections and transactions

A coordinator and several background sessions may write at once, so every
connection sets `busy_timeout` and WAL (readers run beside a writer), and turns
on `foreign_keys`, which SQLite leaves off by default.

WAL is stored in the file. Switching a new database needs an exclusive lock
that SQLite may refuse at once when several processes start together, so
`enable_wal` retries.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def connect(path=None):
    path = Path(path) if path else db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    # isolation_level=None: no implicit (deferred) BEGIN; writes go through tx().
    conn = sqlite3.connect(path, timeout=5, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout = 5000")
    conn.execute("PRAGMA foreign_keys = ON")
    enable_wal(conn)
    migrate(conn)
    return conn


def enable_wal(conn, wait=5.0):
    """WAL lets readers run beside a writer. The mode is stored in the file, so
    only a new database switches. Switching needs an exclusive lock and SQLite
    may refuse with "locked" without honouring busy_timeout when several
    processes try at once, so retry here."""
    deadline = time.monotonic() + wait
    delay = 0.01
    while True:
        try:
            if conn.execute("PRAGMA journal_mode").fetchone()[0] != "wal":
                conn.execute("PRAGMA journal_mode = WAL")
            return
        except sqlite3.OperationalError as e:
            if "locked" not in str(e) or time.monotonic() > deadline:
                raise
            time.sleep(delay)
            delay = min(delay * 2, 0.2)
```

Every write runs in `BEGIN IMMEDIATE`. A default, deferred transaction that
reads and then writes must upgrade its lock, and SQLite answers a contested
upgrade with an immediate "database is locked" (waiting could deadlock).
IMMEDIATE takes the write lock first, so `busy_timeout` queues writers instead.
Slow git checks run before the lock is taken; the database checks re-run inside
it.

```python tangle:~/.claude/plugins/casefile/bin/casefile
@contextlib.contextmanager
def tx(conn):
    """Write transaction that takes the write lock up front.

    A deferred transaction that reads and then writes must upgrade its lock;
    if another writer got there first SQLite fails at once with "database is
    locked" (waiting could deadlock). BEGIN IMMEDIATE waits up to busy_timeout
    for the lock instead, so concurrent sessions queue rather than fail.
    """
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield conn
    except BaseException:
        conn.execute("ROLLBACK")
        raise
    conn.execute("COMMIT")
```

`migrate` runs under the same lock and re-reads `user_version`, so parallel
first starts create the schema once.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def sql_statements(script):
    """Split a migration into statements (trigger bodies stay whole)."""
    stmt = ""
    for line in script.splitlines(keepends=True):
        stmt += line
        if sqlite3.complete_statement(stmt):
            yield stmt
            stmt = ""
    if stmt.strip():
        raise ValueError(f"incomplete SQL in migration: {stmt[:60]!r}")


def migrate(conn):
    """Apply pending MIGRATIONS in one IMMEDIATE transaction. The version is
    re-read under the lock, so processes starting at once migrate only once.
    executescript() would commit mid-way, hence statement by statement."""
    if conn.execute("PRAGMA user_version").fetchone()[0] >= len(MIGRATIONS):
        return
    with tx(conn):
        current = conn.execute("PRAGMA user_version").fetchone()[0]
        for sql in MIGRATIONS[current:]:
            for stmt in sql_statements(sql):
                conn.execute(stmt)
        conn.execute(f"PRAGMA user_version = {len(MIGRATIONS)}")
```

### IDs and labels

Errors are raised as `UserError` and become exit code 1 in `main`.

```python tangle:~/.claude/plugins/casefile/bin/casefile
class UserError(Exception):
    pass


class SilentExit(Exception):
    """Exit with a status code and no message (e.g. `plan show` with no plan)."""

    def __init__(self, code=1):
        super().__init__(code)
        self.code = code
```

`C<n>`, `T<n>`, `W<n>` and `L<n>` are for commands; people get names. Every text
output prints a case or task with its title and a log line with kind + content
(`moved L2 [next] Propose a formatting style… → T2 Format corne.keymap`), and
the skills tell Claude to talk in names with IDs in brackets. `--json` keeps
plain refs.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def parse_id(value, kind):
    """Accept '12' or 'C12' (prefix case-insensitive) for the given kind."""
    s = str(value).strip()
    p = PREFIX[kind]
    if s[:1].upper() == p:
        s = s[1:]
    if not s.isdigit():
        raise UserError(f"invalid {kind} id: {value!r} (expected {p}<n>)")
    return int(s)


def parse_ref(value):
    """Parse 'C12' or 'T34' → (kind, id). Bare numbers are rejected."""
    s = str(value).strip()
    for kind in ("case", "task"):
        if s[:1].upper() == PREFIX[kind] and s[1:].isdigit():
            return kind, int(s[1:])
    raise UserError(f"expected C<n> or T<n>, got {value!r}")


def fmt_id(kind, n):
    return f"{PREFIX[kind]}{n}"


def short(text, n=60):
    """First line of text, cut to n characters, for one-line references."""
    lines = (text or "").strip().splitlines()
    line = lines[0] if lines else ""
    return line if len(line) <= n else line[: n - 1].rstrip() + "…"


# Output names what an ID stands for, so a person never has to look one up:
# cases/tasks by title, logs by kind + content.
def case_label(c):
    return f"{fmt_id('case', c['id'])} {c['title']}"


def task_label(t):
    return f"{fmt_id('task', t['id'])} {t['title']}"


def log_label(r):
    return f"{fmt_id('log', r['id'])} [{r['kind']}] {short(r['content'], 50)}"


def ref_label(conn, kind, n):
    return task_label(get_task(conn, n)) if kind == "task" else case_label(get_case(conn, n))
```

```python tangle:~/.claude/plugins/casefile/bin/casefile
def get_case(conn, cid):
    row = conn.execute("SELECT * FROM cases WHERE id = ?", (cid,)).fetchone()
    if not row:
        raise UserError(f"no such case: {fmt_id('case', cid)}")
    return row


def get_task(conn, tid):
    row = conn.execute("SELECT * FROM tasks WHERE id = ?", (tid,)).fetchone()
    if not row:
        raise UserError(f"no such task: {fmt_id('task', tid)}")
    return row
```

### Input and output

Times are stored in UTC (`datetime('now')`) and shown in local time.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def tilde(path):
    home = str(Path.home())
    return "~" + path[len(home):] if path == home or path.startswith(home + "/") else path


def local_ts(ts, seconds=False):
    """Stored UTC 'YYYY-MM-DD HH:MM:SS' → local time for display."""
    if not ts:
        return ""
    t = datetime.fromisoformat(ts).replace(tzinfo=timezone.utc).astimezone()
    return t.strftime("%Y-%m-%d %H:%M:%S" if seconds else "%Y-%m-%d %H:%M")


def ago(ts):
    """Stored UTC timestamp → '5m ago' / '3h ago' / '4d ago'."""
    if not ts:
        return "never"
    then = datetime.fromisoformat(ts).replace(tzinfo=timezone.utc)
    s = max(0, int((datetime.now(timezone.utc) - then).total_seconds()))
    if s < 3600:
        return f"{s // 60}m ago"
    if s < 48 * 3600:
        return f"{s // 3600}h ago"
    return f"{s // 86400}d ago"
```

`rowdict` is the one way rows leave as `--json`. It swaps plan text for
`has_plan`, so only `plan show` ever prints a plan.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def read_content(value):
    if isinstance(value, list):
        value = " ".join(value) or None
    if value == "-" or value is None and not sys.stdin.isatty():
        data = sys.stdin.read().strip()
    else:
        data = (value or "").strip()
    if not data:
        raise UserError("empty content")
    return data


def out(args, data, text):
    if args.json:
        print(json.dumps(data, indent=2, default=str))
    else:
        print(text)


def rowdict(row, kind=None):
    """Row → dict for output. Plan text never leaves through here (only
    `plan show` prints it); callers see has_plan instead."""
    d = dict(row)
    if "plan" in d:
        d["has_plan"] = d.pop("plan") is not None
    if kind:
        d["ref"] = fmt_id(kind, d["id"])
    return d
```

### Claims

A claim says which Claude Code session works on a task.

* `todo` and `done` are always unclaimed; `active` and `blocked` may be either.
* `task claim`, `task set --status active` on an unclaimed task and `task add
  --status active` claim for the caller.
* Blocking keeps the claim: the same session usually unblocks.
* Marking a task done (`close`, `task set --status done`) clears it. Who
  finished is the `claude_session` of the final log line; a leftover claim would
  read as work in progress. Otherwise only `task release` or `task set --status
  todo` clear it. Claims never expire.

The caller is always `$CLAUDE_CODE_SESSION_ID`, set by Claude Code and never
typed, so an agent cannot pass the wrong id by mistake. No id means a person at
a terminal, or their script: the owner, whom claims do not restrict. `task
claim` and `task ls --mine` need an id and refuse without one. A new
conversation has a new session id, so resuming your own task there means `task
claim --force` after checking the holder.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def claude_session_id():
    """Current Claude Code session id, or None (unset and empty alike)."""
    return os.environ.get("CLAUDE_CODE_SESSION_ID") or None


def caller_id(required=False):
    """Who is acting: the Claude Code session id, never typed by anyone. None
    means a person at a terminal (or their script): the owner, not checked
    against claims."""
    cid = claude_session_id()
    if required and not cid:
        raise UserError("no Claude Code session id: run this inside Claude Code "
                        "(CLAUDE_CODE_SESSION_ID)")
    return cid


def fmt_claim(t):
    if not t["claimed_by"]:
        return "unclaimed"
    return (f"claimed by {t['claimed_by']} since {local_ts(t['claimed_at'])}"
            f" ({ago(t['claimed_at'])})")
```

Another session may *add* to a claimed task but not *change* it:

| allowed | refused with exit 1 unless `--force` |
|---|---|
| `log` (a note on stderr names the holder) — how a coordinator talks to a worker | `task set`, `task release` |
| `move` onto it | `move` off it, `resolve` / `log -r` of its items |
| `ws add` | `ws rm`, `log-rm` |
| `task add` to the case | `plan set`, `plan clear` |

A forced change logs a `claim` note on the task ("<caller> changed T2 … while
claimed by …: <what>"). `close T<n>` lists another session's claim as a ✗ block.
Claims are an agreement between cooperating sessions, not security: anyone can
set the variable.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def holder_info(t):
    """Who holds the claim now, or None. A moved conversation is active under its
    current id, not the one claiming."""
    if not t["claimed_by"]:
        return None
    now = current_id(t["claimed_by"])
    last = None
    if transcript := find_transcript(now):
        then = datetime.fromtimestamp(transcript.stat().st_mtime, timezone.utc)
        last = then.strftime("%Y-%m-%d %H:%M:%S")
    return {
        "session": now,
        "continued_in": now if now != t["claimed_by"] else None,
        "last_active": last,
    }


def holder_activity(t):
    """' (holder last active 25m ago)', or '' when nothing is known."""
    h = holder_info(t)
    parts = [f"continued in {h['continued_in']}"] if h["continued_in"] else []
    if h["last_active"]:
        parts.append(f"last active {ago(h['last_active'])}")
    return f" (holder {', '.join(parts)})" if parts else ""


def guard_claim(conn, t, me, force, what):
    """Changes to a task another Claude Code session has claimed need --force;
    a forced change leaves a `claim` note on the task. Adding to a claimed task
    (log, move onto it, ws add) is not a change and is not checked. Call inside
    the write transaction."""
    if t is None or not t["claimed_by"] or not me or t["claimed_by"] == me:
        return
    if not force:
        raise UserError(f"{task_label(t)} {fmt_claim(t)}: another session's task"
                        f"{holder_activity(t)}; {what} needs --force")
    add_log(conn, t["case_id"], t["id"], "note", "claim",
            f"{me} changed {task_label(t)} while {fmt_claim(t)}: {what}")


def guard_log_task(conn, log_row, me, force, what):
    """guard_claim for the task a log line belongs to (case-level lines: none)."""
    if log_row["task_id"]:
        guard_claim(conn, get_task(conn, log_row["task_id"]), me, force, what)
```

A claim belongs to the conversation, not the session id. Claude Code gives a
running conversation a new session id when it moves to the background (← to the
agents view while busy), so `main` first moves claims held under an
[earlier id](#claude-code-sessions) of the caller. `claimed_at` is kept and a
`claim` note logged. Only Claude Code's own record of the move counts. A fork, a
`/clear` or an idle holder is another session: those are never moved, and a
refusal says when the holder was last active to help decide on `--force`.

This runs before every command, not only those that change claims: `log`,
`status` and `resume` show the holder too. It costs about 1 ms per other holder.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def follow_claims(conn, me):
    """Move claims held under earlier ids of this conversation to its current id."""
    if not me:
        return
    holders = [r[0] for r in conn.execute(
        "SELECT DISTINCT claimed_by FROM tasks WHERE claimed_by IS NOT NULL AND claimed_by != ?",
        (me,),
    )]
    for old in holders:
        if current_id(old) != me:
            continue
        with tx(conn):
            for t in conn.execute(
                "SELECT * FROM tasks WHERE claimed_by = ?", (old,)
            ).fetchall():
                conn.execute("UPDATE tasks SET claimed_by = ? WHERE id = ?", (me, t["id"]))
                add_log(conn, t["case_id"], t["id"], "note", "claim",
                        f"claim followed its conversation from session {old} to {me}")
```

### Cases

`case new` creates the case, its first task (title = case title unless
`--task`), the claim and the workspaces in one transaction. While that is the
only task and keeps the case title, `status` and `resume` show one `C1/T1` line
(`collapsed`).

```python tangle:~/.claude/plugins/casefile/bin/casefile
def collapsed(case, tasks):
    """A case whose only task repeats the case title reads as one item."""
    return len(tasks) == 1 and tasks[0]["title"] == case["title"]


def cmd_case_new(conn, args):
    if args.no_task and (args.ref or args.ws or args.task):
        raise UserError("--no-task cannot be combined with --task, --ref or --ws")
    me = caller_id()
    wss = [] if args.no_task else [detect_workspace(p) for p in (args.ws or [os.getcwd()])]
    with tx(conn):
        cid = conn.execute(
            "INSERT INTO cases(title, share_context, summary) VALUES (?, ?, ?)",
            (args.title, int(args.share), args.summary or ""),
        ).lastrowid
        task, ws_rows = None, []
        if not args.no_task:
            tid = conn.execute(
                """INSERT INTO tasks(case_id, title, status, external_ref,
                                     claimed_by, claimed_at)
                   VALUES (?, ?, ?, ?, ?, CASE WHEN ? IS NULL THEN NULL
                                               ELSE datetime('now') END)""",
                (cid, args.task or args.title, "active" if me else "todo",
                 args.ref or None, me, me),
            ).lastrowid
            ws_rows = [insert_workspace(conn, tid, ws) for ws in wss]
            task = get_task(conn, tid)
    case = get_case(conn, cid)
    parts = [f"{fmt_id('case', cid)} {case['title']}"]
    if task:
        state = (f"{task['status']} (claimed)" if task["claimed_by"]
                 else f"{task['status']} (unclaimed: no Claude Code session id)")
        tpart = f"{fmt_id('task', task['id'])}"
        if task["title"] != case["title"]:
            tpart += f" {task['title']}"
        parts.append(f"{tpart} {state}")
        if task["external_ref"]:
            parts.append(task["external_ref"])
        for w in ws_rows:
            parts.append(f"{fmt_id('workspace', w['id'])} {tilde(w['path'])}"
                         + (f" [{w['branch']}]" if w["branch"] else ""))
    out(
        args,
        {"case": rowdict(case, "case"),
         "task": rowdict(task, "task") if task else None,
         "workspaces": [rowdict(w, "workspace") for w in ws_rows]},
        " · ".join(parts),
    )


def cmd_case_ls(conn, args):
    sql = ("SELECT c.*, (SELECT count(*) FROM tasks t WHERE t.case_id = c.id) AS ntasks"
           " FROM cases c")
    params = []
    if args.status:
        sql += " WHERE status = ?"
        params.append(args.status)
    elif not args.all:
        sql += " WHERE status IN ('open', 'paused')"
    sql += " ORDER BY updated_at DESC, id DESC"
    rows = conn.execute(sql, params).fetchall()
    lines = [
        f"{fmt_id('case', r['id']):<6} {r['status']:<8} {local_ts(r['updated_at'])}  "
        f"{r['title']}  ({r['ntasks']} tasks{', shared' if r['share_context'] else ''})"
        for r in rows
    ]
    out(args, [rowdict(r, "case") for r in rows], "\n".join(lines) or "(none)")


def cmd_case_show(conn, args):
    cid = parse_id(args.id, "case")
    c = get_case(conn, cid)
    tasks = conn.execute(
        "SELECT * FROM tasks WHERE case_id = ? ORDER BY id", (cid,)
    ).fetchall()
    data = rowdict(c, "case")
    data["tasks"] = [rowdict(t, "task") for t in tasks]
    lines = [
        f"{fmt_id('case', cid)} [{c['status']}] {c['title']}",
        f"share_context: {bool(c['share_context'])}  updated: {local_ts(c['updated_at'])}",
    ]
    if c["summary"]:
        lines.append(f"summary: {c['summary']}")
    for t in tasks:
        lines.append(f"  {fmt_id('task', t['id']):<6} {t['status']:<8} {t['title']}")
    out(args, data, "\n".join(lines))
```

`case set --status closed` is refused: use [`close`](#close-a-task-or-case).
`archived` only follows `closed`, so `close` is the one path that finishes a
case's tasks.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def cmd_case_set(conn, args):
    cid = parse_id(args.id, "case")
    ref = fmt_id("case", cid)
    if args.status == "closed":
        raise UserError(f"use `casefile close {ref}` to close a case (it runs the checks)")
    sets, params = [], []
    for col in ("title", "status", "summary"):
        v = getattr(args, col)
        if v is not None:
            sets.append(f"{col} = ?")
            params.append(v)
    if args.share is not None:
        sets.append("share_context = ?")
        params.append(int(args.share))
    if not sets:
        raise UserError("nothing to set")
    with tx(conn):
        c = get_case(conn, cid)
        if args.status == "archived" and c["status"] not in ("closed", "archived"):
            raise UserError(f"{case_label(c)} is {c['status']}; only a closed case can "
                            f"be archived: run `casefile close {ref}` first")
        conn.execute(f"UPDATE cases SET {', '.join(sets)} WHERE id = ?", (*params, cid))
    c = get_case(conn, cid)
    out(args, rowdict(c, "case"), f"{case_label(c)} [{c['status']}]")
```

### Tasks

```python tangle:~/.claude/plugins/casefile/bin/casefile
def cmd_task_add(conn, args):
    cid = parse_id(args.case, "case")
    # active means the caller works on it, as in `task set --status active`
    claimant = caller_id() if args.status == "active" else None
    with tx(conn):
        get_case(conn, cid)
        tid = conn.execute(
            """INSERT INTO tasks(case_id, title, status, summary, external_ref,
                                 claimed_by, claimed_at)
               VALUES (?, ?, ?, ?, ?, ?, CASE WHEN ? IS NULL THEN NULL
                                              ELSE datetime('now') END)""",
            (cid, args.title, args.status, args.summary or "", args.ref or None,
             claimant, claimant),
        ).lastrowid
    t = get_task(conn, tid)
    out(args, rowdict(t, "task"), f"{task_label(t)} [{t['status']}]"
        + (f" · {t['external_ref']}" if t["external_ref"] else ""))


def cmd_task_ls(conn, args):
    sql = "SELECT t.*, c.title AS case_title FROM tasks t JOIN cases c ON c.id = t.case_id"
    params, where = [], []
    if args.case:
        where.append("t.case_id = ?")
        params.append(parse_id(args.case, "case"))
    if args.mine:
        where.append("t.claimed_by = ?")
        params.append(caller_id(required=True))
    if args.status:
        where.append("t.status = ?")
        params.append(args.status)
    elif not args.all:
        where.append("t.status != 'done'")
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += " ORDER BY c.updated_at DESC, c.id DESC, t.id"  # as in `status`
    rows = conn.execute(sql, params).fetchall()
    lines = [
        f"{fmt_id('task', r['id']):<6} {r['status']:<8} {fmt_id('case', r['case_id']):<6} {r['title']}"
        + (f"  [{r['external_ref']}]" if r["external_ref"] else "")
        for r in rows
    ]
    out(args, [rowdict(r, "task") for r in rows], "\n".join(lines) or "(none)")


def cmd_task_set(conn, args):
    tid = parse_id(args.id, "task")
    ref = fmt_id("task", tid)
    git_blocks = git_checks(conn, ref)[0] if args.status == "done" else []
    me = caller_id()
    sets, params = [], []
    for col in ("title", "status", "summary"):
        v = getattr(args, col)
        if v is not None:
            sets.append(f"{col} = ?")
            params.append(v)
    if args.ref is not None:
        sets.append("external_ref = ?")
        params.append(args.ref or None)  # --ref "" clears
    if not sets:
        raise UserError("nothing to set")
    with tx(conn):
        t = get_task(conn, tid)
        if args.status == "done" and t["status"] != "done":
            guard_close(conn, ref, args.force, me, git_blocks)
        guard_claim(conn, t, me, args.force, "task set")
        if args.status == "todo" and t["claimed_by"]:
            sets += ["claimed_by = NULL", "claimed_at = NULL"]
        if args.status == "done":
            # who finished it is on the close/done log line (claude_session)
            sets += ["claimed_by = NULL", "claimed_at = NULL"]
        if args.status == "active" and not t["claimed_by"] and me:
            sets += ["claimed_by = ?", "claimed_at = datetime('now')"]
            params.append(me)
        conn.execute(f"UPDATE tasks SET {', '.join(sets)} WHERE id = ?", (*params, tid))
    t = get_task(conn, tid)
    out(args, rowdict(t, "task"), f"{task_label(t)} [{t['status']}]")
```

`task claim` takes any unclaimed `todo`, `active` or `blocked` task in one atomic
UPDATE (todo → active), so of two sessions racing for a task exactly one wins.
Failure exits 1 naming holder, time and age.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def cmd_task_claim(conn, args):
    """Atomically take an unclaimed task: todo → active; an unclaimed active or
    blocked task keeps its status and gets the claim."""
    tid = parse_id(args.id, "task")
    ref = fmt_id("task", tid)
    me = caller_id(required=True)
    with tx(conn):
        t = get_task(conn, tid)
        cur = conn.execute(
            """UPDATE tasks SET
                 status = CASE WHEN status = 'todo' THEN 'active' ELSE status END,
                 claimed_by = ?, claimed_at = datetime('now')
               WHERE id = ? AND claimed_by IS NULL
                 AND status IN ('todo', 'active', 'blocked')""",
            (me, tid),
        )
        if not cur.rowcount and t["claimed_by"] != me:
            if not args.force:
                holder = holder_activity(t) if t["claimed_by"] else ""
                raise UserError(f"{task_label(t)} not claimable: {t['status']}, "
                                f"{fmt_claim(t)}{holder}")
            conn.execute(
                """UPDATE tasks SET
                     status = CASE WHEN status IN ('todo', 'done') THEN 'active'
                                   ELSE status END,
                     claimed_by = ?, claimed_at = datetime('now')
                   WHERE id = ?""",
                (me, tid),
            )
            add_log(conn, t["case_id"], tid, "note", "claim",
                    f"{me} force-claimed {ref} (was {t['status']}, {fmt_claim(t)})")
    t = get_task(conn, tid)
    out(args, rowdict(t, "task"), f"{task_label(t)}: {t['status']}, {fmt_claim(t)}")


def cmd_task_release(conn, args):
    """Hand a task back: status → todo, claim cleared. Another session's claim
    needs --force."""
    tid = parse_id(args.id, "task")
    ref = fmt_id("task", tid)
    me = caller_id()
    with tx(conn):
        t = get_task(conn, tid)
        if t["status"] == "done":
            raise UserError(f"{task_label(t)} is done; release would reopen it "
                            "(use `task set --status` to reopen deliberately)")
        guard_claim(conn, t, me, args.force, "task release")
        conn.execute(
            """UPDATE tasks SET status = 'todo', claimed_by = NULL, claimed_at = NULL
               WHERE id = ?""",
            (tid,),
        )
    out(args, rowdict(get_task(conn, tid), "task"), f"{task_label(t)} released (todo)")
```

### Plans

Optional markdown on a case or task, current version only; `plan set|clear` add
a `note` log line (topic `plan`), the only history. While a case has one task,
the plan lives on the case.

`resume`, `status` and every `--json` only say that a plan exists (`plan: yes
(updated …)` / `has_plan`). **A person reads a plan with `casefile plan show
<id>` in their own terminal**, which keeps plan text out of the agent's context.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def plan_hint(row, ref):
    if row["plan"] is None:
        return None
    return (f"plan: yes (updated {local_ts(row['plan_updated_at'])})"
            f" — casefile plan show {ref}")


def plan_target(conn, ref):
    """C<n>/T<n> → (display ref, table, id, case_id, task_id)."""
    kind, n = parse_ref(ref)
    if kind == "task":
        return fmt_id(kind, n), "tasks", n, get_task(conn, n)["case_id"], n
    get_case(conn, n)
    return fmt_id(kind, n), "cases", n, n, None
```

`plan set` reads stdin or `--file` as bytes and stores them unchanged; `plan
show` writes them back unchanged, so a plan round-trips exactly (and `plan show
C1 | plan set T1` moves one).

```python tangle:~/.claude/plugins/casefile/bin/casefile
def read_plan(args):
    """Plan text exactly as given (no strip, no newline translation)."""
    if args.file:
        try:
            data = Path(args.file).expanduser().read_bytes()
        except OSError as e:
            raise UserError(f"cannot read {args.file}: {e.strerror}")
    elif sys.stdin is None or sys.stdin.isatty():
        raise UserError("plan set: pipe the plan on stdin or pass --file")
    else:
        stdin = sys.stdin
        data = stdin.buffer.read() if hasattr(stdin, "buffer") else stdin.read()
    text = data.decode("utf-8") if isinstance(data, bytes) else data
    if not text.strip():
        raise UserError("empty plan; use `casefile plan clear` instead")
    return text


def cmd_plan_set(conn, args):
    text = read_plan(args)
    with tx(conn):
        ref, table, n, cid, tid = plan_target(conn, args.ref)
        if tid:
            guard_claim(conn, get_task(conn, tid), caller_id(), args.force, "plan set")
        conn.execute(
            f"UPDATE {table} SET plan = ?, plan_updated_at = datetime('now') WHERE id = ?",
            (text, n),
        )
        lid = add_log(conn, cid, tid, "note", "plan", args.note or "plan updated")
    log = fmt_id("log", lid)
    out(args, {"ref": ref, "log": log},
        f"{ref_label(conn, *parse_ref(ref))}: plan updated")


def cmd_plan_clear(conn, args):
    with tx(conn):
        ref, table, n, cid, tid = plan_target(conn, args.ref)
        had = conn.execute(f"SELECT plan FROM {table} WHERE id = ?", (n,)).fetchone()[0]
        if tid:
            guard_claim(conn, get_task(conn, tid), caller_id(), args.force, "plan clear")
        if had is None:
            out(args, {"ref": ref, "log": None},
                f"{ref_label(conn, *parse_ref(ref))}: has no plan")
            return
        conn.execute(
            f"UPDATE {table} SET plan = NULL, plan_updated_at = datetime('now') WHERE id = ?",
            (n,),
        )
        lid = add_log(conn, cid, tid, "note", "plan", args.note or "plan cleared")
    log = fmt_id("log", lid)
    out(args, {"ref": ref, "log": log},
        f"{ref_label(conn, *parse_ref(ref))}: plan cleared")


def cmd_plan_show(conn, args):
    """Print the plan verbatim for an agent or a pipe; nothing → exit 1."""
    ref, table, n, _, _ = plan_target(conn, args.ref)
    row = conn.execute(
        f"SELECT plan, plan_updated_at FROM {table} WHERE id = ?", (n,)
    ).fetchone()
    if row["plan"] is None:
        raise SilentExit(1)
    if args.json:
        out(args, {"ref": ref, "plan": row["plan"],
                   "plan_updated_at": row["plan_updated_at"]}, "")
        return
    buf = getattr(sys.stdout, "buffer", None)
    if buf is not None:
        sys.stdout.flush()
        buf.write(row["plan"].encode("utf-8"))
        buf.flush()
    else:
        sys.stdout.write(row["plan"])
```

### Workspaces

Git remote, branch and host are detected when the workspace is added, so a task
can be matched from another clone or machine.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def git(path, *args):
    """Output of a read-only git command, or None. Takes no optional locks, so a
    poll of `status` never blocks the user's own git command."""
    try:
        res = subprocess.run(
            ["git", "--no-optional-locks", "-C", str(path), *args],
            capture_output=True,
            text=True,
            timeout=5,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    return res.stdout.strip() if res.returncode == 0 else None


def current_branch(p):
    return git(p, "symbolic-ref", "--short", "-q", "HEAD") or git(
        p, "rev-parse", "--short", "HEAD"
    )


def hostname():
    return socket.gethostname()


def detect_workspace(path):
    """Return dict(kind, path, repo_remote, branch, main_path, host) for a dir.

    main_path is the main checkout a worktree belongs to (where `git worktree
    add` recreates it from); None for plain repos and dirs.
    """
    p = Path(path).expanduser().resolve()
    if not p.is_dir():
        raise UserError(f"not a directory: {p}")
    ws = {"kind": "dir", "path": str(p), "repo_remote": None, "branch": None,
          "main_path": None, "host": hostname()}
    if not git(p, "rev-parse", "--show-toplevel"):
        return ws
    git_dir = git(p, "rev-parse", "--absolute-git-dir")
    common = git(p, "rev-parse", "--path-format=absolute", "--git-common-dir")
    if git_dir and common and git_dir != common:
        ws["kind"] = "worktree"
        c = Path(common)
        ws["main_path"] = str(c.parent if c.name == ".git" else c)
    else:
        ws["kind"] = "repo"
    ws["branch"] = current_branch(p)
    ws["repo_remote"] = git(p, "remote", "get-url", "origin")
    return ws
```

```python tangle:~/.claude/plugins/casefile/bin/casefile
def insert_workspace(conn, tid, ws, note=""):
    conn.execute(
        """INSERT INTO workspaces(task_id, kind, path, repo_remote, branch,
                                  main_path, host, note)
           VALUES (:task_id, :kind, :path, :repo_remote, :branch,
                   :main_path, :host, :note)
           ON CONFLICT(task_id, path) DO UPDATE SET
             kind = excluded.kind, repo_remote = excluded.repo_remote,
             branch = excluded.branch, main_path = excluded.main_path,
             host = excluded.host,
             note = CASE WHEN excluded.note != '' THEN excluded.note ELSE note END""",
        {**ws, "task_id": tid, "note": note or ""},
    )
    return conn.execute(
        "SELECT * FROM workspaces WHERE task_id = ? AND path = ?", (tid, ws["path"])
    ).fetchone()


def cmd_ws_add(conn, args):
    tid = parse_id(args.task, "task")
    ws = detect_workspace(args.path or os.getcwd())
    with tx(conn):
        get_task(conn, tid)
        row = insert_workspace(conn, tid, ws, args.note)
    out(
        args,
        rowdict(row, "workspace"),
        f"{fmt_id('workspace', row['id'])} {row['kind']} {row['path']}"
        + (f" ({row['branch']})" if row["branch"] else ""),
    )


def cmd_ws_ls(conn, args):
    tid = parse_id(args.task, "task")
    get_task(conn, tid)
    rows = conn.execute(
        "SELECT * FROM workspaces WHERE task_id = ? ORDER BY id", (tid,)
    ).fetchall()
    out(
        args,
        [rowdict(r, "workspace") for r in rows],
        "\n".join(fmt_workspace(r) for r in rows) or "(none)",
    )


def cmd_ws_rm(conn, args):
    wid = parse_id(args.id, "workspace")
    with tx(conn):
        row = conn.execute("SELECT * FROM workspaces WHERE id = ?", (wid,)).fetchone()
        if not row:
            raise UserError(f"no such workspace: {fmt_id('workspace', wid)}")
        guard_claim(conn, get_task(conn, row["task_id"]), caller_id(), args.force,
                    f"ws rm {fmt_id('workspace', wid)}")
        conn.execute("DELETE FROM workspaces WHERE id = ?", (wid,))
    out(args, {"deleted": fmt_id("workspace", wid)},
        f"deleted {fmt_id('workspace', wid)} {tilde(row['path'])}")
```

The path is checked live on `resume` and `status`:

| result | meaning |
|---|---|
| `ok` | folder exists, on the registered branch |
| `now on <branch>` | another branch is checked out |
| `on host <h>` | path missing, but registered on another machine |
| `MISSING — recreate: git -C <main> worktree add …` | removed worktree |
| `MISSING` | folder moved or removed |

```python tangle:~/.claude/plugins/casefile/bin/casefile
def workspace_status(row):
    """Live check: ok | now on <branch> | on host <h> | MISSING [— hint]."""
    p = Path(row["path"])
    if not p.is_dir():
        if row["host"] and row["host"] != hostname():
            return f"on host {row['host']}"
        main = row["main_path"]
        if row["kind"] == "worktree" and main and Path(main).is_dir():
            return (
                f"MISSING — recreate: git -C {main} worktree add {row['path']}"
                f" {row['branch'] or ''}".rstrip()
            )
        return "MISSING"
    if row["kind"] == "dir" or not row["branch"]:
        return "ok"
    cur = current_branch(p)
    return "ok" if cur == row["branch"] else f"now on {cur}"


def fmt_workspace(r, live=False):
    s = f"{fmt_id('workspace', r['id']):<6} {r['kind']:<8} {r['path']}"
    if r["branch"]:
        s += f" [{r['branch']}]"
    if r["main_path"]:
        s += f" (of {r['main_path']})"
    if r["host"] and r["host"] != hostname():
        s += f" @{r['host']}"
    if r["repo_remote"]:
        s += f" <{r['repo_remote']}>"
    if r["note"]:
        s += f" — {r['note']}"
    if live:
        s += f"  ({workspace_status(r)})"
    return s
```

### Logs

`log` accepts the content as trailing words, a quoted string, or stdin (`-` or
no content). It inserts the line and closes its `--resolves` items in one
transaction: an unknown id rolls both back.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def add_log(conn, cid, tid, kind, topic, content):
    """Insert a log line stamped with Claude Code session, host and cwd."""
    cur = conn.execute(
        """INSERT INTO logs(case_id, task_id, kind, topic, content,
                            claude_session, host, cwd)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
        (cid, tid, kind, topic or "", content,
         claude_session_id(), hostname(), os.getcwd()),
    )
    return cur.lastrowid


def fmt_log(r):
    scope = fmt_id("task", r["task_id"]) if r["task_id"] else fmt_id("case", r["case_id"])
    topic = f" #{r['topic']}" if r["topic"] else ""
    done = ""
    if r["resolved_at"]:
        done = (f" (resolved by {fmt_id('log', r['resolved_by'])})"
                if r["resolved_by"] else " (resolved)")
    return (f"- {fmt_id('log', r['id'])} {local_ts(r['created_at'])} {scope}"
            f" [{r['kind']}]{topic} {r['content']}{done}")


def cmd_log(conn, args):
    kind, n = parse_ref(args.ref)
    content = read_content(args.content)
    closes = [parse_id(i, "log") for i in args.resolves or []]
    me = caller_id()
    with tx(conn):
        if kind == "task":
            t = get_task(conn, n)
            cid, tid = t["case_id"], n
            if t["claimed_by"] and me and t["claimed_by"] != me:
                # adding is allowed: this is how a coordinator talks to a worker
                print(f"casefile: note: {task_label(t)} {fmt_claim(t)}; logged anyway",
                      file=sys.stderr)
        else:
            get_case(conn, n)
            cid, tid = n, None
        lid = add_log(conn, cid, tid, args.kind, args.topic, content)
        already = resolve_logs(conn, closes, by=lid, me=me, force=args.force)
    row = conn.execute("SELECT * FROM logs WHERE id = ?", (lid,)).fetchone()
    text = f"{log_label(row)} → {ref_label(conn, kind, n)}"
    for line in fmt_resolved(conn, closes, already, "resolves"):
        text += f"\n  {line}"
    out(args, rowdict(row, "log"), text)


def cmd_log_rm(conn, args):
    lid = parse_id(args.id, "log")
    with tx(conn):
        row = conn.execute("SELECT * FROM logs WHERE id = ?", (lid,)).fetchone()
        if not row:
            raise UserError(f"no such log: {fmt_id('log', lid)}")
        guard_log_task(conn, row, caller_id(), args.force, f"log-rm {fmt_id('log', lid)}")
        conn.execute("DELETE FROM logs WHERE id = ?", (lid,))
    out(args, {"deleted": fmt_id("log", lid)}, f"deleted {log_label(row)}")
```

`next` and `blocker` logs are open items: they show first on resume (not again
under recent) until resolved or their task is `done`.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def resolve_logs(conn, ids, by=None, me=None, force=False):
    """Close open items; `by` is the log that closed them (None: closed
    directly, no outcome logged). Already-closed items keep their resolver.
    Items on another session's claimed task need force. Returns the ids that
    were already closed."""
    already = []
    for lid in ids:
        if lid == by:
            raise UserError(f"{fmt_id('log', lid)} cannot resolve itself")
        r = conn.execute("SELECT * FROM logs WHERE id = ?", (lid,)).fetchone()
        if not r:
            raise UserError(f"no such log: {fmt_id('log', lid)}")
        if r["resolved_at"]:
            already.append(lid)
            continue
        guard_log_task(conn, r, me, force, f"resolve {fmt_id('log', lid)}")
        conn.execute(
            "UPDATE logs SET resolved_at = datetime('now'), resolved_by = ? WHERE id = ?",
            (by, lid),
        )
    return already


def fmt_resolved(conn, ids, already, verb):
    """One line per item: `<verb> L<n> …`, or `already resolved L<n> …`."""
    lines = []
    for i in ids:
        r = conn.execute("SELECT * FROM logs WHERE id = ?", (i,)).fetchone()
        lines.append(f"{'already resolved' if i in already else verb} {log_label(r)}")
    return lines


def cmd_resolve(conn, args):
    ids = [parse_id(i, "log") for i in args.ids]
    by = parse_id(args.by, "log") if args.by else None
    with tx(conn):
        already = resolve_logs(conn, ids, by=by, me=caller_id(), force=args.force)
    data = {"resolved": [fmt_id("log", i) for i in ids if i not in already],
            "already_resolved": [fmt_id("log", i) for i in already]}
    out(args, data, "\n".join(fmt_resolved(conn, ids, already, "resolved")))
```

`move` carries items to another task or case and leaves a note where they were.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def cmd_move(conn, args):
    """Carry log lines (typically open items) to another task or case. The
    source keeps a note pointing to where they went; search follows via the
    logs_au trigger."""
    kind, n = parse_ref(args.to)
    target = fmt_id(kind, n)
    ids = [parse_id(i, "log") for i in args.ids]
    moved, labels = [], []
    with tx(conn):
        label = ref_label(conn, kind, n)
        if kind == "task":
            cid, tid = get_task(conn, n)["case_id"], n
        else:
            get_case(conn, n)
            cid, tid = n, None
        for lid in ids:
            r = conn.execute("SELECT * FROM logs WHERE id = ?", (lid,)).fetchone()
            if not r:
                raise UserError(f"no such log: {fmt_id('log', lid)}")
            if (r["case_id"], r["task_id"]) == (cid, tid):
                continue
            # moving onto a claimed task adds to it (allowed); moving off one
            # takes from it
            guard_log_task(conn, r, caller_id(), args.force,
                           f"move {fmt_id('log', lid)} to {target}")
            conn.execute(
                "UPDATE logs SET case_id = ?, task_id = ? WHERE id = ?", (cid, tid, lid)
            )
            add_log(conn, r["case_id"], r["task_id"], "note", r["topic"],
                    f"Moved {fmt_id('log', lid)} [{r['kind']}] to {target}: {r['content']}")
            moved.append(fmt_id("log", lid))
            labels.append(log_label(r))
    out(args, {"moved": moved, "to": target},
        f"moved {'; '.join(labels)} → {label}" if moved else "(nothing to move)")
```

### Search

Plain words are quoted and ANDed; FTS5 syntax (`prefix*`, `OR`, `"…"`) is passed
through.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def fts_query(q):
    """Quote each whitespace token unless the user wrote FTS syntax."""
    if any(c in q for c in '"*():') or any(
        w in q.split() for w in ("AND", "OR", "NOT", "NEAR")
    ):
        return q
    return " ".join('"' + t.replace('"', '""') + '"' for t in q.split())


def cmd_search(conn, args):
    sql = """SELECT entity, ref_id, case_id,
                    snippet(search_fts, -1, '[', ']', '…', 12) AS snip,
                    bm25(search_fts, 0, 0, 0, 5.0, 2.0, 5.0, 1.0) AS score
             FROM search_fts WHERE search_fts MATCH ?"""
    params = [fts_query(args.query)]
    if args.case:
        sql += " AND case_id = ?"
        params.append(parse_id(args.case, "case"))
    sql += " ORDER BY score LIMIT ?"
    params.append(args.limit)
    try:
        rows = conn.execute(sql, params).fetchall()
    except sqlite3.OperationalError as e:
        raise UserError(f"bad search query: {e}")
    data = [
        {
            "ref": fmt_id(r["entity"], int(r["ref_id"])),
            "case": fmt_id("case", int(r["case_id"])),
            "snippet": r["snip"],
        }
        for r in rows
    ]
    lines = [f"{d['ref']:<7} ({d['case']}) {d['snippet']}" for d in data]
    out(args, data, "\n".join(lines) or "(no matches)")
```

`here` finds the cases registered for a folder: same path or a parent, or the
same git remote and branch.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def here_rows(conn, cwd):
    """Workspaces matching cwd: same folder (or parent), or same remote+branch."""
    try:
        info = detect_workspace(cwd)
    except UserError:
        info = {"repo_remote": None, "branch": None}
    rows = conn.execute(
        """SELECT w.*, t.title AS task_title, t.status AS task_status,
                  c.id AS case_id, c.title AS case_title, c.status AS case_status
           FROM workspaces w JOIN tasks t ON t.id = w.task_id
           JOIN cases c ON c.id = t.case_id
           ORDER BY c.updated_at DESC"""
    ).fetchall()
    hits = []
    for r in rows:
        wp = Path(r["path"])
        same_path = cwd == wp or wp in cwd.parents
        same_repo = (
            info["repo_remote"]
            and r["repo_remote"] == info["repo_remote"]
            and r["branch"] == info["branch"]
        )
        if same_path or same_repo:
            hits.append(r)
    return hits


def cmd_here(conn, args):
    cwd = Path(args.path or os.getcwd()).expanduser().resolve()
    data = [
        {
            "case": fmt_id("case", r["case_id"]),
            "case_title": r["case_title"],
            "case_status": r["case_status"],
            "task": fmt_id("task", r["task_id"]),
            "task_title": r["task_title"],
            "task_status": r["task_status"],
            "workspace": fmt_id("workspace", r["id"]),
            "path": r["path"],
        }
        for r in here_rows(conn, cwd)
    ]
    lines = [
        f"{d['case']} [{d['case_status']}] {d['case_title']} → "
        f"{d['task']} [{d['task_status']}] {d['task_title']}  ({d['path']})"
        for d in data
    ]
    out(args, data, "\n".join(lines) or f"(nothing registered for {cwd})")
```

### Status overview

Read-only overview of state and what has drifted from the log.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def git_state(row):
    """Uncommitted files, ahead/behind upstream, last commit date; None for dirs
    and missing paths."""
    p = Path(row["path"])
    if row["kind"] == "dir" or not p.is_dir():
        return None
    porcelain = git(p, "status", "--porcelain")
    ab = git(p, "rev-list", "--left-right", "--count", "@{upstream}...HEAD")
    behind, ahead = (int(x) for x in ab.split()) if ab else (None, None)
    return {
        "dirty": len(porcelain.splitlines()) if porcelain is not None else None,
        "upstream": ab is not None,
        "ahead": ahead,
        "behind": behind,
        "last_commit": git(p, "log", "-1", "--format=%cs"),
    }


def fmt_git(g):
    if not g:
        return ""
    parts = [f"{g['dirty']} uncommitted" if g["dirty"] else "clean"]
    if not g["upstream"]:
        parts.append("no upstream")
    else:
        if g["ahead"]:
            parts.append(f"↑{g['ahead']} unpushed")
        if g["behind"]:
            parts.append(f"↓{g['behind']} behind")
    if g["last_commit"]:
        parts.append(f"last commit {g['last_commit']}")
    return " · ".join(parts)
```

```python tangle:~/.claude/plugins/casefile/bin/casefile
def case_status(conn, c, focus_task=None, stale_days=7, here_ids=()):
    """Overview of one case: counts, tasks, workspaces (live + git) and
    warnings about state that has drifted from the log."""
    cid = c["id"]
    all_tasks = conn.execute(
        "SELECT * FROM tasks WHERE case_id = ? ORDER BY id", (cid,)
    ).fetchall()
    tasks = [t for t in all_tasks if not focus_task or t["id"] == focus_task["id"]]
    open_rows = conn.execute(
        """SELECT * FROM logs WHERE case_id = ? AND kind IN ('next', 'blocker')
           AND resolved_at IS NULL ORDER BY id""",
        (cid,),
    ).fetchall()
    last_log = conn.execute(
        "SELECT max(created_at) FROM logs WHERE case_id = ?", (cid,)
    ).fetchone()[0]
    claude = claude_sessions(conn, "case_id = ?", (cid,))
    # a folder a started task works in: its git state says nothing about done tasks
    in_use = {(r["host"], r["path"]) for r in conn.execute(
        """SELECT w.host, w.path FROM workspaces w JOIN tasks t ON t.id = w.task_id
           WHERE t.case_id = ? AND t.status IN ('active', 'blocked')""",
        (cid,),
    )}
    warnings, task_data, counts = [], [], {}
    for t in tasks:
        tid, tref = t["id"], fmt_id("task", t["id"])
        counts[t["status"]] = counts.get(t["status"], 0) + 1
        mine = [r for r in open_rows if r["task_id"] == tid]
        nexts = [r for r in mine if r["kind"] == "next"]
        blockers = [r for r in mine if r["kind"] == "blocker"]
        if t["status"] == "active" and not nexts:
            warnings.append(f"{task_label(t)}: active but no open next step")
        if t["status"] == "blocked" and not blockers:
            warnings.append(f"{task_label(t)}: blocked but no open blocker logged")
        if t["status"] == "done" and mine:
            items = "; ".join(log_label(r) for r in mine)
            warnings.append(f"{task_label(t)}: done but has open items: {items}")
        wss = []
        for w in conn.execute(
            "SELECT * FROM workspaces WHERE task_id = ? ORDER BY id", (tid,)
        ):
            live = workspace_status(w)
            g = git_state(w)
            wref = fmt_id("workspace", w["id"])
            handed_on = t["status"] == "done" and (w["host"], w["path"]) in in_use
            if live.startswith("MISSING") or (live.startswith("now on") and not handed_on):
                warnings.append(f"{wref} ({tref}) {live}")
            if t["status"] == "done" and not handed_on and g and (g["dirty"] or g["ahead"]):
                warnings.append(f"{wref} ({tref}) task done but {fmt_git(g)}")
            wss.append({**rowdict(w, "workspace"), "live": live, "git": g})
        task_data.append(
            {
                **rowdict(t, "task"),
                "holder": holder_info(t),
                "open_items": [rowdict(r, "log") for r in mine],
                "blockers": [r["content"] for r in blockers],
                "workspaces": wss,
            }
        )
    if c["status"] == "open":
        last = last_log or c["updated_at"]
        age = datetime.now(timezone.utc) - datetime.fromisoformat(last).replace(
            tzinfo=timezone.utc
        )
        if age.days >= stale_days:
            warnings.append(f"stale: no log for {age.days}d")
    return {
        **rowdict(c, "case"),
        "here": cid in here_ids,
        "collapsed": collapsed(c, all_tasks) and not focus_task,
        "task_counts": counts,
        "open_items": len(open_rows),
        "last_log_at": last_log,
        "last_claude_session": claude[0] if claude else None,
        "tasks": task_data,
        "warnings": warnings,
    }
```

```python tangle:~/.claude/plugins/casefile/bin/casefile
def fmt_task_meta(t):
    meta = []
    if t["external_ref"]:
        meta.append(f"ref: {t['external_ref']}")
    if t["claimed_by"]:
        meta.append(f"claimed by {t['claimed_by']} ({ago(t['claimed_at'])})")
    return meta


def fmt_ws_line(w):
    g = fmt_git(w["git"])
    return (f"{w['ref']:<4} {w['kind']} {w['path']}"
            + (f" [{w['branch']}]" if w["branch"] else "")
            + f" — {w['live']}" + (f" · {g}" if g else ""))


def fmt_status(d):
    here = "  ← here" if d["here"] else ""
    tail = (f" · {d['open_items']} open · last log {ago(d['last_log_at'])}"
            + (" · shared" if d["share_context"] else ""))
    if d["collapsed"]:
        t = d["tasks"][0]
        claim = ", claimed" if t["claimed_by"] else ""
        L = [f"{d['ref']}/{t['ref']} {d['title']} [{d['status']} · {t['status']}{claim}]{here}",
             "  " + " · ".join([f"updated {ago(d['updated_at'])}", *fmt_task_meta(t)]) + tail]
    else:
        counts = ", ".join(f"{n} {st}" for st, n in sorted(d["task_counts"].items()))
        ntasks = sum(d["task_counts"].values())
        L = [f"{d['ref']} [{d['status']}] {d['title']}{here}",
             f"  updated {ago(d['updated_at'])} · {ntasks} task{'s' * (ntasks != 1)}"
             + (f" ({counts})" if counts else "") + tail]
    c = d["last_claude_session"]
    if c:
        L.append(f"  Claude: {c['id']} ({c['where']}, {ago(c['last_at'])})")
    for w in d["warnings"]:
        L.append(f"  ! {w}")
    for t in d["tasks"]:
        indent = "  "
        if not d["collapsed"]:
            line = f"  {t['ref']:<5} [{t['status']}] {t['title']}"
            for m in fmt_task_meta(t):
                line += f" · {m}"
            line += f" · updated {ago(t['updated_at'])}"
            if t["open_items"]:
                line += f" · {len(t['open_items'])} open"
            L.append(line)
            indent = "        "
        for b in t["blockers"]:
            L.append(f"{indent}blocker: {b}")
        for w in t["workspaces"]:
            L.append(indent + fmt_ws_line(w))
    return "\n".join(L)


def cmd_status(conn, args):
    here_ids = {r["case_id"] for r in here_rows(conn, Path(os.getcwd()).resolve())}
    if args.ref:
        c, focus_task, _, _ = log_scope(conn, args.ref)
        cases = [(c, focus_task)]
    else:
        sql = "SELECT * FROM cases"
        if not args.all:
            sql += " WHERE status IN ('open', 'paused')"
        rows = conn.execute(sql + " ORDER BY updated_at DESC, id DESC").fetchall()
        rows.sort(key=lambda r: r["id"] not in here_ids)
        cases = [(r, None) for r in rows]
    data = [case_status(conn, c, ft, args.stale_days, here_ids) for c, ft in cases]
    out(args, data, "\n\n".join(fmt_status(d) for d in data) or "(no open cases)")
```

### Close a task or case

`done` and `closed` are guarded: `close C<n>|T<n>` and `task set --status done`
refuse while something would be lost. With `--force`, `close` writes the skipped
blocks into the final `done` log (topic `close`).

| blocks (✗) | warns (!) |
|---|---|
| open `next`/`blocker` items in scope | branch has no upstream |
| task: claimed by another session | HEAD not merged into origin's default branch |
| case: tasks not `done`, except clean ones that close with it (below) | workspace `MISSING` / switched branch |
| workspace: uncommitted files or unpushed commits | |

Not merged is only a warning: spikes and branch-only work never merge. The close
skill asks about it, since a closed case is hidden from `status` and the pending
merge with it.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def default_branch(p):
    """origin's default branch as 'origin/<name>', if known."""
    head = git(p, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")
    if head:
        return head
    for b in ("origin/main", "origin/master"):
        if git(p, "rev-parse", "--verify", "-q", b):
            return b
    return None


def close_scope(conn, ref):
    """C<n>/T<n> → (kind, id, case_id, tasks in scope)."""
    kind, n = parse_ref(ref)
    if kind == "task":
        t = get_task(conn, n)
        return kind, n, t["case_id"], [t]
    get_case(conn, n)
    tasks = conn.execute(
        "SELECT * FROM tasks WHERE case_id = ? ORDER BY id", (n,)
    ).fetchall()
    return kind, n, n, tasks


def git_checks(conn, ref):
    """Git state of the workspaces in scope: (blocks, warnings, unclean task ids).

    Blocks: uncommitted or unpushed work. Warnings: no upstream, not merged into
    origin's default branch, workspace missing or switched. Runs git (slow), so
    callers do it before taking the write lock.
    """
    _, _, _, tasks = close_scope(conn, ref)
    blocks, warnings, unclean = [], [], set()
    by_path = {}
    for t in tasks:
        for w in conn.execute(
            "SELECT * FROM workspaces WHERE task_id = ? ORDER BY id", (t["id"],)
        ):
            if w["path"] in by_path:
                if by_path[w["path"]]:
                    unclean.add(t["id"])
                continue
            wref, p = fmt_id("workspace", w["id"]), w["path"]
            live = workspace_status(w)
            if live != "ok":
                warnings.append(f"{wref} {p}: {live}")
            g = git_state(w)
            mine = []
            if g:
                if g["dirty"]:
                    mine.append(f"{wref} {p}: {g['dirty']} uncommitted file(s)")
                if g["ahead"]:
                    mine.append(f"{wref} {p}: {g['ahead']} unpushed commit(s)")
                if not g["upstream"]:
                    warnings.append(f"{wref} {p}: branch has no upstream")
                base = default_branch(Path(p))
                if base and git(Path(p), "rev-parse", "--abbrev-ref", "HEAD") != base.split("/", 1)[1]:
                    merged = subprocess.run(
                        ["git", "-C", p, "merge-base", "--is-ancestor", "HEAD", base],
                        capture_output=True,
                    ).returncode == 0
                    if not merged:
                        warnings.append(f"{wref} {p}: HEAD not merged into {base}")
            by_path[p] = mine
            blocks += mine
            if mine:
                unclean.add(t["id"])
    return blocks, warnings, unclean
```

A case's unfinished task closes along with it when it is clean (no open items,
no git blocks) and either `active` + claimed by the caller, or the case's
**only** task and unclaimed. So a single-task case closes in one step; blocked
tasks, other sessions' tasks and unclaimed tasks of multi-task cases still
block.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def db_blocks(conn, ref, caller, unclean=()):
    """Blocks found in the database, and the unfinished tasks that may close
    along with a case: (blocks, closable task ids). Cheap; re-run inside the
    write transaction that closes."""
    kind, n, _, tasks = close_scope(conn, ref)
    col = "task_id" if kind == "task" else "case_id"
    items = conn.execute(
        f"""SELECT * FROM logs WHERE {col} = ? AND kind IN ('next', 'blocker')
            AND resolved_at IS NULL ORDER BY id""",
        (n,),
    ).fetchall()
    blocks = [f"{fmt_id('log', r['id'])} open {r['kind']}: {r['content']}" for r in items]
    with_items = {r["task_id"] for r in items}
    closable = []
    for t in tasks:
        if t["status"] == "done":
            continue
        tref = fmt_id("task", t["id"])
        foreign = bool(t["claimed_by"] and caller) and t["claimed_by"] != caller
        if kind == "task":
            if foreign:
                blocks.append(f"{task_label(t)} {fmt_claim(t)}{holder_activity(t)}")
            closable.append(t["id"])
            continue
        clean = t["id"] not in with_items and t["id"] not in unclean
        own = t["status"] == "active" and caller and t["claimed_by"] == caller
        sole = (len(tasks) == 1 and not t["claimed_by"]
                and t["status"] in ("todo", "active"))
        if clean and (own or sole):
            closable.append(t["id"])
        else:
            claim = f" ({fmt_claim(t)})" if t["claimed_by"] else ""
            activity = holder_activity(t) if foreign else ""
            blocks.append(f"{tref} still {t['status']}: {t['title']}{claim}{activity}")
    return blocks, closable


def guard_close(conn, ref, force, caller, git_blocks):
    """Refuse while anything blocks, unless forced. Call inside the write
    transaction; git_blocks come from git_checks before it."""
    blocks = db_blocks(conn, ref, caller)[0] + git_blocks
    if blocks and not force:
        raise UserError(
            f"cannot mark done {ref}:\n"
            + "\n".join(f"  ✗ {b}" for b in blocks)
            + f"\nfix these, use `casefile close {ref}`, or pass --force"
        )
```

```python tangle:~/.claude/plugins/casefile/bin/casefile
def cmd_close(conn, args):
    kind, n = parse_ref(args.ref)
    ref = fmt_id(kind, n)
    caller = caller_id()
    git_blocks, warnings, unclean = git_checks(conn, ref)

    def report(blocks):
        data = {"ref": ref, "ok": not blocks, "blocks": blocks,
                "warnings": warnings, "closed": False}
        lines = [f"close {ref}: " + ("ready" if not blocks else f"{len(blocks)} blocking")]
        lines += [f"  ✗ {b}" for b in blocks] + [f"  ! {w}" for w in warnings]
        return data, lines

    if args.dry_run:
        blocks, _ = db_blocks(conn, ref, caller, unclean)
        data, lines = report(blocks + git_blocks)
        out(args, data, "\n".join(lines))
        return
    with tx(conn):
        blocks, closable = db_blocks(conn, ref, caller, unclean)
        blocks += git_blocks
        data, lines = report(blocks)
        if blocks and not args.force:
            out(args, data, "\n".join(lines))
            raise UserError("not closed: fix the ✗ items or pass --force")
        content = args.summary or f"Closed {ref}"
        if blocks:
            content += " [forced past: " + "; ".join(blocks) + "]"
        _, _, cid, tasks = close_scope(conn, ref)
        task_ids = [t["id"] for t in tasks if t["status"] != "done"
                    and (args.force or t["id"] in closable)]
        lid = add_log(conn, cid, n if kind == "task" else None, "done", "close", content)
        for tid in task_ids:
            conn.execute(
                """UPDATE tasks SET status = 'done', claimed_by = NULL, claimed_at = NULL
                   WHERE id = ?""",
                (tid,),
            )
        if kind == "task" and args.summary:
            conn.execute("UPDATE tasks SET summary = ? WHERE id = ?", (args.summary, n))
        if kind == "case":
            conn.execute("UPDATE cases SET status = 'closed' WHERE id = ?", (n,))
    data.update(closed=True, log=fmt_id("log", lid),
                tasks_done=[fmt_id("task", t) for t in task_ids])
    lines.append(
        f"{ref_label(conn, kind, n)}: {'closed' if kind == 'case' else 'done'}"
        + (" · tasks done: " + ", ".join(task_label(get_task(conn, t)) for t in task_ids)
           if kind == "case" and task_ids else "")
        + (" · FORCED" if blocks else "")
    )
    out(args, data, "\n".join(lines))
```

### Claude Code sessions

Each log stores the session id, host and cwd. Transcripts live per folder
(`~/.claude/projects/<encoded cwd>/<id>.jsonl`), so `claude --resume <id>` only
finds a session from the folder it ran in. `casefile claude C<n>` lists the
sessions that logged there and prints `cd <cwd> && claude --resume <id>`.

When a conversation moves to a new session id, Claude Code (2.1.352) ends the old
transcript with a `continued-in` record naming the new one. `current_id` follows
those records. If the old session is used again afterwards, newer messages follow
the record and it counts as a session of its own. A new id without a transcript
holds nothing (it was stopped before its first message), so the conversation is
still under the old one, unless the new id is the one asking. The record is
undocumented:
without it, ids are simply compared and a moved session has to take its task over
with `--force`.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def find_transcript(claude_session):
    """Claude Code keeps transcripts at <config>/projects/<encoded cwd>/<id>.jsonl."""
    base = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude")
    return next(iter((base / "projects").glob(f"*/{claude_session}.jsonl")), None)


def transcript_cwd(path):
    """First `cwd` recorded in a transcript: the folder `claude --resume` needs."""
    try:
        with open(path, encoding="utf-8") as f:
            for line in f:
                try:
                    cwd = json.loads(line).get("cwd")
                except (ValueError, AttributeError):
                    continue
                if cwd:
                    return cwd
    except OSError:
        pass
    return None


def continued_in(claude_session):
    """The id this session moved to, if moving was the last thing it did."""
    transcript = find_transcript(claude_session)
    if not transcript:
        return None
    try:
        with open(transcript, "rb") as f:
            size = f.seek(0, os.SEEK_END)
            f.seek(max(0, size - 65536))
            tail = f.read().decode("utf-8", "replace").splitlines()
    except OSError:
        return None
    for line in reversed(tail):
        try:
            rec = json.loads(line)
        except ValueError:
            continue
        if not isinstance(rec, dict):
            continue
        if rec.get("type") == "continued-in":
            new = rec.get("continuedInSessionId")
            return new if isinstance(new, str) and re.fullmatch(r"[\w-]+", new) else None
        if rec.get("type") in ("user", "assistant"):
            return None  # used again after the move, or never moved
    return None


def current_id(claude_session):
    """Follow a conversation through its id changes to the id it has now."""
    seen, cur = {claude_session}, claude_session
    while new := continued_in(cur):
        if new in seen:
            return claude_session  # circular: no proof of anything
        if new != caller_id() and not find_transcript(new):
            break  # stopped before its first message: nothing moved
        seen.add(new)
        cur = new
    return cur


def claude_sessions(conn, scope_sql, scope_params):
    """Claude Code sessions that wrote logs in scope, newest first, each with the
    folder `claude --resume` must run in and whether this host has it."""
    rows = conn.execute(
        f"""SELECT claude_session AS id, max(created_at) AS last_at,
                   min(created_at) AS first_at, count(*) AS nlogs,
                   (SELECT host FROM logs x WHERE x.claude_session = l.claude_session
                    ORDER BY x.id DESC LIMIT 1) AS host,
                   (SELECT cwd FROM logs x WHERE x.claude_session = l.claude_session
                    ORDER BY x.id DESC LIMIT 1) AS cwd
            FROM logs l WHERE {scope_sql} AND claude_session IS NOT NULL
            GROUP BY claude_session ORDER BY last_at DESC""",
        scope_params,
    ).fetchall()
    result = []
    for r in rows:
        d = dict(r)
        # reopening an id the conversation has left would show an outdated copy
        now = current_id(d["id"])
        moved = find_transcript(now) if now != d["id"] else None
        d["continued_in"] = now if moved else None
        transcript = moved or find_transcript(d["id"])
        d["transcript"] = str(transcript) if transcript else None
        if transcript:
            d["cwd"] = transcript_cwd(transcript) or d["cwd"]
            d["where"] = f"continued in {now}" if moved else "local"
        elif d["host"] and d["host"] != hostname():
            d["where"] = f"host {d['host']}"
        else:
            d["where"] = "transcript missing"
        resume = f"claude --resume {d['continued_in'] or d['id']}"
        d["command"] = f"cd {d['cwd']} && {resume}" if d["cwd"] else resume
        result.append(d)
    return result


def cmd_claude(conn, args):
    _, _, scope_sql, params = log_scope(conn, args.ref)
    sessions = claude_sessions(conn, scope_sql, params)
    if args.last:
        local = [d for d in sessions if d["transcript"]]
        if not local:
            raise UserError(f"no resumable Claude Code session on this host for {args.ref}")
        out(args, local[0], local[0]["command"])
        return
    lines = []
    for d in sessions:
        lines.append(
            f"{d['id']}  {local_ts(d['last_at'])}  {d['nlogs']} logs  "
            f"{d['host'] or '?'}:{d['cwd'] or '?'}  ({d['where']})"
        )
        lines.append(f"  {d['command']}")
    out(args, sessions, "\n".join(lines) or "(no Claude Code sessions recorded)")
```

### Resume a case

The context bundle for a fresh session: goal, tasks, workspaces, open items,
recent log.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def log_scope(conn, ref):
    """Resolve C<n>/T<n> → (case, focus_task, where-sql, params).

    In scope: the whole case, or the focus task + case-level logs
    (+ sibling tasks when share_context).
    """
    kind, n = parse_ref(ref)
    focus_task = get_task(conn, n) if kind == "task" else None
    cid = focus_task["case_id"] if focus_task else n
    c = get_case(conn, cid)
    if focus_task and not c["share_context"]:
        return c, focus_task, "case_id = ? AND (task_id IS NULL OR task_id = ?)", (
            cid,
            focus_task["id"],
        )
    return c, focus_task, "case_id = ?", (cid,)


def cmd_resume(conn, args):
    c, focus_task, scope_sql, scope_params = log_scope(conn, args.ref)
    cid = c["id"]
    tasks = conn.execute(
        "SELECT * FROM tasks WHERE case_id = ? ORDER BY id", (cid,)
    ).fetchall()
    ws_by_task = {}
    for w in conn.execute(
        """SELECT w.* FROM workspaces w JOIN tasks t ON t.id = w.task_id
           WHERE t.case_id = ? ORDER BY w.id""",
        (cid,),
    ):
        ws_by_task.setdefault(w["task_id"], []).append(w)

    open_items = conn.execute(
        f"""SELECT * FROM logs WHERE {scope_sql} AND kind IN ('next', 'blocker')
            AND resolved_at IS NULL
            AND (task_id IS NULL OR task_id IN
                 (SELECT id FROM tasks WHERE status != 'done'))
            ORDER BY created_at, id""",
        scope_params,
    ).fetchall()
    # Open items have their own section; keep them out of the recent list.
    open_ids = [r["id"] for r in open_items]
    recent = conn.execute(
        f"""SELECT * FROM logs WHERE {scope_sql}
            AND id NOT IN ({",".join("?" * len(open_ids))})
            ORDER BY created_at DESC, id DESC LIMIT ?""",
        (*scope_params, *open_ids, args.logs),
    ).fetchall()[::-1]
    claude = claude_sessions(conn, scope_sql, scope_params)
    single = collapsed(c, tasks)

    data = {
        "case": rowdict(c, "case"),
        "focus_task": fmt_id("task", focus_task["id"]) if focus_task else None,
        "collapsed": single,
        "tasks": [
            {
                **rowdict(t, "task"),
                "holder": holder_info(t),
                "workspaces": [
                    {**rowdict(w, "workspace"), "live": workspace_status(w)}
                    for w in ws_by_task.get(t["id"], [])
                ],
            }
            for t in tasks
        ],
        "open_items": [rowdict(r, "log") for r in open_items],
        "recent_logs": [rowdict(r, "log") for r in recent],
        "last_claude_session": claude[0] if claude else None,
    }

    def task_lines(t):
        L = []
        meta = []
        if t["external_ref"]:
            meta.append(f"ref: {t['external_ref']}")
        if t["claimed_by"]:
            meta.append(fmt_claim(t))
        if meta:
            L.append(" · ".join(meta))
        if plan_hint(t, fmt_id("task", t["id"])):
            L.append(plan_hint(t, fmt_id("task", t["id"])))
        if t["summary"]:
            L.append(t["summary"])
        for w in ws_by_task.get(t["id"], []):
            L.append("- " + fmt_workspace(w, live=True))
        return L

    if single:
        t = tasks[0]
        L = [f"# {fmt_id('case', cid)}/{fmt_id('task', t['id'])}: {c['title']}", ""]
        L.append(f"status: {c['status']} · task: {t['status']} · "
                 f"updated: {local_ts(c['updated_at'])}")
    else:
        L = [f"# {fmt_id('case', cid)}: {c['title']}", ""]
        L.append(f"status: {c['status']} · share_context: {bool(c['share_context'])} · "
                 f"updated: {local_ts(c['updated_at'])}")
    if claude:
        cl = claude[0]
        L.append(
            f"last Claude Code session: {cl['id']} ({cl['host'] or '?'}:{cl['cwd'] or '?'},"
            f" {cl['where']}) · all: `casefile claude {args.ref}`"
        )
    if plan_hint(c, fmt_id("case", cid)):
        L.append(plan_hint(c, fmt_id("case", cid)))
    if focus_task and not single:
        L.append(f"focus: {fmt_id('task', focus_task['id'])} {focus_task['title']}")
    if c["summary"]:
        L += ["", c["summary"]]
    if single:
        L += [""] + task_lines(tasks[0]) + [""]
    else:
        L += ["", "## Tasks", ""]
        for t in tasks:
            mark = " ←" if focus_task and t["id"] == focus_task["id"] else ""
            L.append(f"### {fmt_id('task', t['id'])} [{t['status']}] {t['title']}{mark}")
            L += task_lines(t)
            L.append("")
    if open_items:
        L += ["## Open next steps / blockers", ""]
        L += [fmt_log(r) for r in open_items]
        L.append("")
    L += [f"## Recent log (last {len(recent)})", ""]
    L += [fmt_log(r) for r in recent] or ["(empty)"]
    out(args, data, "\n".join(L).rstrip())
```

### Command line

```python tangle:~/.claude/plugins/casefile/bin/casefile
FORCE_CLAIM = "change it even though another Claude Code session claimed the task (logged)"


def build_parser():
    p = argparse.ArgumentParser(
        prog="casefile",
        description="Durable case/task/workspace/log memory shared by Claude Code "
        "sessions. IDs: C<n> case, T<n> task, W<n> workspace, L<n> log. "
        "Exit codes: 0 ok, 1 refused/not found/blocked, 2 usage.",
    )
    p.add_argument("--version", action="version", version=f"casefile {version()}")
    p.add_argument("--json", action="store_true", help="machine-readable output")
    p.add_argument("--db", help="database path (default: $CASEFILE_DB or XDG data dir)")
    sub = p.add_subparsers(dest="cmd", required=True)

    # case
    pc = sub.add_parser("case", help="manage cases").add_subparsers(dest="sub", required=True)
    x = pc.add_parser("new", help="create case (+ first task, claimed, cwd registered)")
    x.add_argument("title")
    x.add_argument("--summary", help="one-line goal")
    g = x.add_mutually_exclusive_group()
    g.add_argument("--task", help="first task title (default: case title)")
    g.add_argument("--no-task", action="store_true", help="create the case only")
    x.add_argument("--ref", help="external reference of the first task")
    x.add_argument("--ws", action="append", metavar="PATH",
                   help="workspace for the first task (repeatable; default cwd)")
    x.add_argument("--share", action="store_true", help="tasks share log context")
    x.set_defaults(fn=cmd_case_new)
    x = pc.add_parser("ls", help="list cases (open/paused by default)")
    x.add_argument("--status", choices=CASE_STATUS)
    x.add_argument("--all", action="store_true")
    x.set_defaults(fn=cmd_case_ls)
    x = pc.add_parser("show", help="show case and its tasks")
    x.add_argument("id")
    x.set_defaults(fn=cmd_case_show)
    x = pc.add_parser("set", help="update case fields (close with `close`)")
    x.add_argument("id")
    x.add_argument("--title")
    x.add_argument("--status", choices=CASE_STATUS)
    x.add_argument("--summary")
    x.add_argument("--share", action=argparse.BooleanOptionalAction, default=None)
    x.set_defaults(fn=cmd_case_set)

    # task
    pt = sub.add_parser("task", help="manage tasks").add_subparsers(dest="sub", required=True)
    x = pt.add_parser("add", help="add task to case")
    x.add_argument("case")
    x.add_argument("title")
    x.add_argument("--status", choices=("todo", "active", "blocked"), default="todo")
    x.add_argument("--summary")
    x.add_argument("--ref", help="external reference: URL, ticket key, issue number")
    x.set_defaults(fn=cmd_task_add)
    x = pt.add_parser("ls", help="list tasks (not done by default)")
    x.add_argument("case", nargs="?")
    x.add_argument("--status", choices=TASK_STATUS)
    x.add_argument("--all", action="store_true")
    x.add_argument("--mine", action="store_true",
                   help="only tasks claimed by this Claude Code session")
    x.set_defaults(fn=cmd_task_ls)
    x = pt.add_parser("set", aliases=["edit"], help="update task fields")
    x.add_argument("id")
    x.add_argument("--title")
    x.add_argument("--status", choices=TASK_STATUS)
    x.add_argument("--summary")
    x.add_argument("--ref", help='external reference; --ref "" clears it')
    x.add_argument("--force", action="store_true",
                   help="mark done despite close checks / change another session's task")
    x.set_defaults(fn=cmd_task_set)
    x = pt.add_parser("claim", help="take an unclaimed task for this Claude Code session")
    x.add_argument("id")
    x.add_argument("--force", action="store_true",
                   help="claim whatever its status/claimant (logged)")
    x.set_defaults(fn=cmd_task_claim)
    x = pt.add_parser("release", help="hand a claimed task back (→ todo)")
    x.add_argument("id")
    x.add_argument("--force", action="store_true",
                   help="release another session's claim (logged)")
    x.set_defaults(fn=cmd_task_release)

    # plan
    pp = sub.add_parser("plan", help="current plan of a case/task").add_subparsers(
        dest="sub", required=True
    )
    x = pp.add_parser("set", help="store plan from stdin or --file")
    x.add_argument("ref", help="C<n> or T<n>")
    x.add_argument("--file", help="read plan from this file instead of stdin")
    x.add_argument("--note", help="log line text (default 'plan updated')")
    x.add_argument("--force", action="store_true", help=FORCE_CLAIM)
    x.set_defaults(fn=cmd_plan_set)
    x = pp.add_parser("show", help="print plan verbatim (exit 1 if none)")
    x.add_argument("ref", help="C<n> or T<n>")
    x.set_defaults(fn=cmd_plan_show)
    x = pp.add_parser("clear", help="remove plan")
    x.add_argument("ref", help="C<n> or T<n>")
    x.add_argument("--note", help="log line text (default 'plan cleared')")
    x.add_argument("--force", action="store_true", help=FORCE_CLAIM)
    x.set_defaults(fn=cmd_plan_clear)

    # workspace
    pw = sub.add_parser("ws", help="manage task workspaces").add_subparsers(
        dest="sub", required=True
    )
    x = pw.add_parser("add", help="register directory (default cwd) on task")
    x.add_argument("task")
    x.add_argument("path", nargs="?")
    x.add_argument("--note")
    x.set_defaults(fn=cmd_ws_add)
    x = pw.add_parser("ls", help="list task workspaces")
    x.add_argument("task")
    x.set_defaults(fn=cmd_ws_ls)
    x = pw.add_parser("rm", help="remove workspace")
    x.add_argument("id")
    x.add_argument("--force", action="store_true", help=FORCE_CLAIM)
    x.set_defaults(fn=cmd_ws_rm)

    # log
    x = sub.add_parser("log", help="append log line to case (C<n>) or task (T<n>)")
    x.add_argument("ref")
    x.add_argument("content", nargs="*", help="text, or '-' / omitted to read stdin")
    x.add_argument("--kind", "-k", choices=LOG_KINDS, default="note")
    x.add_argument("--topic", "-t")
    x.add_argument(
        "--resolves", "-r", action="append", type=lambda v: v.split(","),
        metavar="L<n>[,L<n>]", help="open items this line closes (repeatable)",
    )
    x.add_argument("--force", action="store_true",
                   help="resolve items of another session's claimed task (logged)")
    x.set_defaults(fn=cmd_log)
    x = sub.add_parser("log-rm", help="delete log line")
    x.add_argument("id")
    x.add_argument("--force", action="store_true", help=FORCE_CLAIM)
    x.set_defaults(fn=cmd_log_rm)
    x = sub.add_parser("resolve", help="close next/blocker log lines")
    x.add_argument("ids", nargs="+")
    x.add_argument("--by", metavar="L<n>", help="log line that closed them")
    x.add_argument("--force", action="store_true", help=FORCE_CLAIM)
    x.set_defaults(fn=cmd_resolve)
    x = sub.add_parser("move", help="move log lines to another task/case")
    x.add_argument("ids", nargs="+", metavar="L<n>")
    x.add_argument("--to", required=True, metavar="T<n>|C<n>")
    x.add_argument("--force", action="store_true",
                   help="move items off another session's claimed task (logged)")
    x.set_defaults(fn=cmd_move)

    x = sub.add_parser("search", help="full-text search (FTS5)")
    x.add_argument("query")
    x.add_argument("--case")
    x.add_argument("--limit", type=int, default=20)
    x.set_defaults(fn=cmd_search)
    x = sub.add_parser("here", help="cases/tasks registered for cwd")
    x.add_argument("path", nargs="?")
    x.set_defaults(fn=cmd_here)
    x = sub.add_parser("resume", help="context bundle for case or task")
    x.add_argument("ref", help="C<n> or T<n>")
    x.add_argument("--logs", type=int, default=30, help="recent log lines")
    x.set_defaults(fn=cmd_resume)
    x = sub.add_parser("claude", help="Claude Code sessions that logged here + resume command")
    x.add_argument("ref", help="C<n> or T<n>")
    x.add_argument("--last", action="store_true",
                   help="print only the resume command of the newest session on this host")
    x.set_defaults(fn=cmd_claude)
    x = sub.add_parser("status", help="overview: open cases, tasks, workspaces, warnings")
    x.add_argument("ref", nargs="?", help="C<n> or T<n> (default: all open cases)")
    x.add_argument("--all", action="store_true", help="include closed/archived cases")
    x.add_argument("--stale-days", type=int, default=7,
                   help="warn when an open case has no log for this long (default 7)")
    x.set_defaults(fn=cmd_status)
    x = sub.add_parser("close", help="close a task/case after checks")
    x.add_argument("ref", help="C<n> or T<n>")
    x.add_argument("--summary", help="outcome; logged as the final done line")
    x.add_argument("--dry-run", action="store_true", help="only show the checks")
    x.add_argument("--force", action="store_true", help="close despite blocking checks")
    x.set_defaults(fn=cmd_close)
    x = sub.add_parser("path", help="print database path")
    x.set_defaults(fn=lambda conn, args: print(args.db or db_path()))
    return p
```

argparse fills the optional content positional of `log` *before* it reads later
options, so words after `-k/-t` end up as "unknown" extras — `main` reattaches
them. For the same reason `--resolves/-r` takes one value (comma list allowed)
and repeats, instead of `nargs="+"`, which would swallow the content.

```python tangle:~/.claude/plugins/casefile/bin/casefile
def main(argv=None):
    parser = build_parser()
    # argparse fills `log`'s optional content positional before reading later
    # options, so trailing words after `-k/-t` land in extras: reattach them.
    args, extra = parser.parse_known_args(argv)
    if extra:
        if args.cmd != "log" or any(e.startswith("-") and e != "-" for e in extra):
            parser.error(f"unrecognized arguments: {' '.join(extra)}")
        args.content = [*args.content, *extra]
    if getattr(args, "resolves", None):
        args.resolves = [i for group in args.resolves for i in group if i]
    try:
        conn = connect(args.db)
        follow_claims(conn, claude_session_id())
        args.fn(conn, args)
    except UserError as e:
        print(f"casefile: {e}", file=sys.stderr)
        return 1
    except SilentExit as e:
        return e.code
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

## Skills

Skills call `casefile` from PATH. `status` and the reference skill are
model-invocable (read-only, or acting on an explicit request); open, resume,
checkpoint and close are manual (`disable-model-invocation`).

### Reference skill

Lets Claude log or look things up when asked mid-conversation ("note that in
the casefile"), and tells background sessions how to claim their task.

```md tangle:~/.claude/plugins/casefile/skills/casefile/SKILL.md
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
```

### Open

One `case new` does case + first task + claim + workspace in one transaction;
the skill only chooses `--task` / `--no-task` from the conversation.

```md tangle:~/.claude/plugins/casefile/skills/open/SKILL.md
---
name: open
description: >-
  Open a new case for the current work: case + first task (claimed by this
  session) + current folder as workspace, in one step. MANUAL TRIGGER ONLY.
disable-model-invocation: true
argument-hint: "[title]"
---

# Open a case

CLI: `casefile` (on PATH while the plugin is enabled).

Talk to the user in names, with the ID in brackets: "the formatting task
(T2)", "the open item about pushing the branch". Mention log IDs only when the
user has to act on one. The user may describe things in words; map them to
IDs yourself.

1. Run `casefile here`. If this folder already belongs to an open case, show it
   and ask whether to resume that (→ `/casefile:resume C<n>`) or open a new one.
2. Title: use `$ARGUMENTS`; if empty, propose one from the conversation and
   confirm with the user. Goal: one line, from the conversation or asked.
3. Choose the first task from the conversation (no need to classify "simple"):
   * one goal, nothing else named → default: `casefile case new "<title>"
     --summary "<goal>" [--ref <ticket/URL>]` (T1 = case title, claimed).
   * several pieces named → `--task "<the one starting now>"`, then
     `casefile task add C<n> "<other>"` for each (todo, unclaimed).
   * coordinator only ("background sessions will do these") → `--no-task`, then
     `casefile task add` each.
   Extra folders/repos the user named → repeat `--ws <path>` (default: cwd).
4. If the output says `unclaimed: no Claude Code session id`, mention it; the
   task can be claimed later from a Claude Code session with
   `casefile task claim T<n>`.
5. Only if the user gave or approved a plan, store it on the case:
   `casefile plan set C<n> <<'EOF'` … `EOF` (task plans only once there are
   several tasks). Never write one that repeats the tasks, or a spec or other
   document in the repo: it goes stale. Point to the document with `--ref` or
   the case summary instead.
6. If the conversation already holds decisions or next steps, log them
   (`casefile log T<n> -k decision|next ...`).
7. Report the `case new` output line, and mention `/casefile:checkpoint` to save
   progress, `/casefile:resume C<n>` to continue later, `/casefile:close C<n>`
   when done.
```

### Resume

Claude's working folder is fixed at launch. Workspaces outside it need
`/add-dir <path>` before Claude can edit files there, so the skill points that
out instead of `cd`-ing around.

```md tangle:~/.claude/plugins/casefile/skills/resume/SKILL.md
---
name: resume
description: >-
  Resume earlier work from the casefile: load a case/task's context (tasks,
  workspaces, open next steps, recent log) into this conversation. MANUAL
  TRIGGER ONLY.
disable-model-invocation: true
argument-hint: "[C<n> | T<n> | search text]"
---

# Resume a case

CLI: `casefile` (on PATH while the plugin is enabled).

Talk to the user in names, with the ID in brackets: "the formatting task
(T2)", "the open item about pushing the branch". Mention log IDs only when the
user has to act on one. The user may describe things in words; map them to
IDs yourself.

1. Pick the target from `$ARGUMENTS`:
   * `C<n>` / `T<n>` → use it.
   * Other text → `casefile search "<text>"`; pick the obvious case, or ask.
   * Empty → `casefile here` then `casefile case ls`. One clear match in this
     folder → use it; otherwise list the candidates and ask.
2. Run `casefile resume <ref>` and read the whole output — it is the memory.
3. Check the output:
   * `on host <h>` → the folder lives on another machine; match by remote here.
   * `MISSING — recreate: …` → a removed worktree; offer to run the command.
   * `MISSING` → tell the user; the folder was moved or removed.
   * `now on <branch>` → note the mismatch; ask before switching branches.
   * Path outside this session's working directory → suggest `/add-dir <path>`.
   * `last Claude Code session:` → mention it; the user can reopen that
     conversation with `casefile claude <ref> --last` (prints the command).
   * `plan: yes (…)` → note it exists; run `casefile plan show <ref>` only when
     about to act on it, not just to summarise.
   * a task `claimed by <id>` of another session → do not work on it.
4. If this session is to work on one task `T<n>`: `casefile task claim T<n>`.
   A new conversation has a new session id, so resuming your own task usually
   fails here. Then show the holder, claim age and when it was last active, run
   `casefile claude T<n>` (shows whether the holder is an earlier session of
   this case), and **ask** whether to take over with `casefile task claim T<n>
   --force`. Never force unasked.
5. Reply briefly:
   * Goal (case title/summary) and task statuses.
   * Open next steps / blockers, in order.
   * Last decisions that matter for continuing.
   * Proposed next action, and which task it belongs to.
   Ask which task to continue if more than one is active.
6. From here on, use this case/task for `/casefile:checkpoint` and for any
   logging the user asks for.
```

### Status

Read-only overview, so it is model-invocable: Claude may run it for "what am I
working on?". Unlike resume it does not load the log into context; it shows
state and what has drifted.

```md tangle:~/.claude/plugins/casefile/skills/status/SKILL.md
---
name: status
description: >-
  Overview of casefile state: open cases, task statuses and claims, open item
  counts, workspaces (live path/branch check, uncommitted/unpushed git state),
  last Claude Code session, and warnings about drift. Use when the user asks
  what they are working on, what is open/in progress/unpushed across cases, or
  for the state of a case or task. Read-only.
argument-hint: "[C<n> | T<n>] [--all]"
---

# Casefile status

CLI: `casefile` (on PATH while the plugin is enabled).

Talk to the user in names, with the ID in brackets: "the formatting task
(T2)", "the open item about pushing the branch". Mention log IDs only when the
user has to act on one. The user may describe things in words; map them to
IDs yourself.

1. Run `casefile status $ARGUMENTS` (no argument → all open/paused cases; the
   current folder's case is marked `← here` and listed first; a case whose only
   task repeats its title shows as one `C<n>/T<n>` line).
2. Show it compactly:
   * Warnings (`!` lines) first, grouped by case.
   * Then per case: status, task counts, open items, last log/Claude Code
     session; tasks with status, ref, claim; workspaces with their git state.
   Names first, IDs in brackets; drop nothing that is a warning.
3. For each warning, suggest the fix, do not apply it:
   * `active but no open next step` → `/casefile:checkpoint`, or log a `next`.
   * `done but has open items` → `casefile log T<n> -k done -r L<n> …` or
     `casefile resolve`.
   * `blocked but no open blocker` → log the blocker, or `casefile task set`.
   * `MISSING` / `now on <branch>` / `task done but … uncommitted|unpushed` →
     name the folder and the git action needed.
   * `stale` → resume it (`/casefile:resume C<n>`) or `casefile case set
     C<n> --status paused`, or close it (`/casefile:close C<n>`).
4. Never write to the casefile here; that is checkpoint's job.
```

### Checkpoint

```md tangle:~/.claude/plugins/casefile/skills/checkpoint/SKILL.md
---
name: checkpoint
description: >-
  Save progress from this conversation into the casefile: decisions, outcomes,
  next steps, blockers, task status, plan changes and touched workspaces.
  MANUAL TRIGGER ONLY.
disable-model-invocation: true
argument-hint: "[C<n> | T<n>]"
---

# Checkpoint to the casefile

CLI: `casefile` (on PATH while the plugin is enabled).

Talk to the user in names, with the ID in brackets: "the formatting task
(T2)", "the open item about pushing the branch". Mention log IDs only when the
user has to act on one. The user may describe things in words; map them to
IDs yourself.

1. Target: `$ARGUMENTS`, else the case/task from an earlier `/casefile:open` or
   `/casefile:resume` in this conversation, else the tasks this session has
   claimed (`casefile task ls --mine`), else `casefile here`. Several
   candidates or none → ask. Do not create cases here; point to
   `/casefile:open`.
2. Run `casefile resume <ref> --logs 50` so you do not duplicate what is stored
   and know the open items.
3. From the conversation since the last checkpoint, distil log lines (one fact
   each, self-contained, with file/branch/PR names):
   * `decision` — what was chosen and why.
   * `done` — finished outcomes.
   * `next` — concrete next actions still open.
   * `blocker` — what waits on whom/what.
   * `ref` — links, paths, commands worth finding again.
   Skip chatter, dead ends that taught nothing, and secrets.
4. Write them with `casefile log T<n> -k <kind> -t <topic> "<content>"`
   (case-level facts on `C<n>`). Several tasks touched → log on each.
5. Close open `next`/`blocker` items that are now handled: the `done` line for
   the outcome carries `-r L<n>[,L<n>]`. Items dropped without an outcome →
   `casefile resolve L<n>`. Check the resume output for items finished earlier
   in this conversation, not only by the last step.
6. Update state: `casefile task set T<n> --status ... --summary "<current
   state>"`, and add tasks the work spawned (`casefile task add`). The summary
   says where the task stands; do not copy open `next` items into it.
   * A second task appeared and T1 still carries the case title → suggest a
     specific T1 title and ask.
   * The case plan was really T1's → offer `casefile plan show C1 | casefile
     plan set T1 --note "moved from C1"` plus a new overall plan on C1 (or
     `casefile plan clear C1`). Ask first.
   * A change is refused because another session holds the claim → write
     everything else first, then ask once whether to take the task over: name
     it, the claim age and when the holder was last active (`casefile claude
     T<n>` shows whether it is an earlier session of this case). Yes →
     `casefile task claim T<n> --force`, then redo what was refused. Never
     force unasked.
7. `casefile ws add T<n> <path>` for folders/repos/worktrees worked in that are
   not yet registered.
8. Plan changed in this conversation → `casefile plan set C<n>|T<n> --note
   "<what changed>" <<'EOF'` with the whole current plan … `EOF`. Unchanged →
   skip.
9. Show a compact list of what was written: one line each, kind + content,
   IDs only in brackets.
```

### Close

Manual only: it changes state and needs judgment about what happens to open
items. The checks live in the CLI (`close`, guarded status changes), so they
hold whoever calls them.

```md tangle:~/.claude/plugins/casefile/skills/close/SKILL.md
---
name: close
description: >-
  Close a casefile task or case: final checkpoint, check for open items,
  unfinished or foreign-claimed tasks and unlanded git work, settle each, then
  close with an outcome. MANUAL TRIGGER ONLY.
disable-model-invocation: true
argument-hint: "[C<n> | T<n>]"
---

# Close a task or case

CLI: `casefile` (on PATH while the plugin is enabled).

Talk to the user in names, with the ID in brackets: "the formatting task
(T2)", "the open item about pushing the branch". Mention log IDs only when the
user has to act on one. The user may describe things in words; map them to
IDs yourself.

1. Target: `$ARGUMENTS`, else the case/task from an earlier open/resume in this
   conversation, else the tasks this session has claimed (`casefile task ls
   --mine`), else `casefile here`. Several candidates or none → ask. One
   claimed task that is its case's only task → close the case.
2. Save the conversation first: follow `/casefile:checkpoint` for the target
   (distil decisions/outcomes, close handled items with `-k done -r L<n>`).
3. `casefile close <ref> --dry-run`. `✗` lines block, `!` lines only warn.
   Your own clean active tasks (and the sole task of a single-task case) close
   along with the case and are not listed.
4. Settle each `✗` with the user, one question for all of them:
   * open item finished → `casefile log T<n> -k done -r L<n> "<outcome>"`.
   * open item dropped → `casefile resolve L<n>`.
   * open item carries over → `casefile move L<n>... --to T<m>|C<m>` (create
     the target with `casefile task add` / `casefile case new` if needed).
   * task still open → close it (`casefile close T<n>`), or move its items and
     close it.
   * task claimed by another session → say when it was claimed, when the holder
     was last active and whether `casefile claude T<n>` shows an earlier session
     of this case, and ask whether to take it over. Yes → `casefile task claim
     T<n> --force`, then continue. No → that session should close or release it.
   * uncommitted / unpushed → name the folder and the git step (commit, push,
     PR). Do not run git unless the user asks.
   `HEAD not merged` (`!`) does not block, but a closed case is hidden from
   `casefile status`, so a pending merge is easily forgotten. Ask, also when
   the dry run says `ready`:
   * merge/PR first → `casefile log C<n> -k next "Merge <branch> into <base>"`
     (skip if already logged). The case stays open; a task may still close.
     When closing a case, stop here and report it.
   * close anyway (spike, branch-only work) → continue.
   Mention other `!` warnings (no upstream, missing) without asking.
5. Re-run `casefile close <ref> --dry-run` until it says `ready`.
6. `casefile close <ref> --summary "<one-line outcome>"`. Use `--force` only
   when the user explicitly accepts the remaining `✗` items; it records them in
   the log.
7. Report by name: what was resolved/moved and what is now done/closed.
```
