---
created: 2026-12-14
tool: claude
tags: [ai, plugin, worklog, sqlite]
---
<!-- SYNAPSES -->
- **up:** [claude_config](claude_config.md)
***
<!-- /SYNAPSES -->

# Claude plugin: worklog

<!-- TOC -->
- [Model](#model)
- [Install](#install)
- [Usage](#usage)
- [Plugin manifest](#plugin-manifest)
- [CLI](#cli)
- [Skills](#skills)
  - [Reference skill](#reference-skill)
  - [Start](#start)
  - [Resume](#resume)
  - [Status](#status)
  - [Finish](#finish)
  - [Checkpoint](#checkpoint)
- [Tests](#tests)
<!-- /TOC -->

Durable, searchable memory for work that spans folders and outlives one Claude
session's context. A single-file Python CLI (stdlib only) over SQLite + FTS5, and
manual skills that drive it. Work is stored explicitly — nothing is captured by
hooks — so a fresh session can pick up exactly where an earlier one stopped.

## Model

```text
session  S<n>  title, status (open|paused|done|archived), share_context, summary
 └─ task T<n>  title, status (todo|active|blocked|done), summary
     └─ workspace W<n>  kind (dir|repo|worktree), path, git remote, branch,
                        main_path (worktree's main checkout), host, note
log      L<n>  belongs to a session, optionally a task
               kind (note|decision|blocker|next|done|ref), topic, content,
               claude_session, host, cwd, resolved_at, resolved_by (L<n>)
```

* **share_context** — only affects `resume T<n>`: also show sibling tasks' logs.
  Off by default: unrelated tasks in one session do not pollute each other.
  `resume S<n>` always shows the whole session.
* **next / blocker** logs are *open items*: shown first on resume (and not again
  under recent) until resolved or their task is marked `done`. Close them with
  the line that finished them — `worklog log T3 -k done -r L7 "…"` sets
  `resolved_by` — or bare `worklog resolve L7 [--by L<n>]`.
* **workspaces** store git remote + branch + host, not just the path. On resume
  each is checked live:

  | kind | detected by | live status |
  |---|---|---|
  | `repo` | git dir == common dir | `ok`, `now on <branch>` |
  | `worktree` | git dir != common dir; `main_path` = main checkout | same; removed → `MISSING — recreate: git -C <main> worktree add …` |
  | `dir` | not in git | `ok` |

  A missing path registered on another host shows `on host <h>`, not `MISSING`.
* **Claude sessions** — each log stores `$CLAUDE_CODE_SESSION_ID`, host and cwd.
  Claude Code keeps transcripts per folder (`~/.claude/projects/<encoded
  cwd>/<id>.jsonl`), so `claude --resume <id>` only finds a session from the
  folder it ran in. `worklog claude S<n>` lists the sessions that logged there,
  takes the folder from the transcript when it is on this machine, and prints
  `cd <cwd> && claude --resume <id>`.
* **times** are stored in UTC (`datetime('now')`) and shown in local time.
* **status** — `worklog status` is the dashboard; `resume` is the context
  bundle. Status adds git state per workspace (uncommitted files, ahead/behind
  upstream, last commit; ~3 git calls each) and warns about drift:

  | warning | means |
  |---|---|
  | `active but no open next step` | nothing planned for an active task |
  | `blocked but no open blocker logged` | status and log disagree |
  | `done but has open items` | items resume hides once the task is done |
  | `MISSING` / `now on <branch>` | workspace moved or switched |
  | `task done but … uncommitted/unpushed` | work not landed |
  | `stale: no log for Nd` | open session untouched for `--stale-days` (7) |
* **finish** — `done` is guarded. `worklog finish S<n>|T<n>` (and
  `task|session set --status done`) refuse while something would be lost:

  | blocks (✗) | warns (!) |
  |---|---|
  | open `next`/`blocker` items in scope | branch has no upstream |
  | session: tasks not `done` | HEAD not merged into origin's default branch |
  | workspace: uncommitted files | workspace `MISSING` / switched branch |
  | workspace: unpushed commits | |

  `--dry-run` shows the checks; `--force` finishes anyway and writes the forced
  blocks into the final `done` log line (topic `finish`). Open items that carry
  over go elsewhere with `worklog move L<n> --to T<m>`; the source keeps a note.
  A workspace shared by several tasks is checked for each of them, so another
  task's uncommitted work also blocks; use `--force` and say why.
  Not-merged is only a warning: spikes and branch-only work never merge.
* **database** — global, not per-repo, since one session spans repos:
  `$WORKLOG_DB`, else `${XDG_DATA_HOME:-~/.local/share}/worklog/worklog.db`.
  Outside the plugin dir, so it survives reinstalls. `worklog path` prints it.

Schema changes go in a new `MIGRATIONS` entry; `PRAGMA user_version` tracks what
ran.

## Install

From the `joakimmj` marketplace (see [claude_config](claude_config.md)):

* `/plugin install worklog@joakimmj`

Bump `version` in the [plugin manifest](#plugin-manifest) on every change, then
`/plugin marketplace update joakimmj` and `/plugin update worklog@joakimmj`.

## Usage

```text
/worklog:start <title>          # new session + task, register cwd
/worklog:resume [S<n>|T<n>|text] # load context into a fresh Claude session
/worklog:checkpoint [T<n>]      # distil this conversation into log lines
/worklog:status [S<n>|T<n>]     # overview + warnings (also model-invocable)
/worklog:finish [S<n>|T<n>]     # settle open items, then mark done
```

Outside Claude, run the CLI directly:

```sh
alias worklog='python3 ~/dev/dotfiles/dist/claude/plugins/worklog/bin/worklog'
worklog session ls
worklog log T3 -k next -t api "Wire refresh endpoint"
worklog search "refresh*"
worklog resume T3
worklog log T3 -k done -r L12 "Refresh endpoint wired (PR #41)"
eval "$(worklog claude S1 --last)"   # reopen the last Claude session of S1
```

## Plugin manifest

```json tangle:~/.claude/plugins/worklog/.claude-plugin/plugin.json
{
  "name": "worklog",
  "version": "0.4.0",
  "description": "Durable session/task/workspace/log memory (SQLite + FTS5) to resume work across Claude sessions and folders.",
  "author": {
    "name": "zero_ir",
    "email": "joakim@myrvoll.dev"
  }
}
```

## CLI

Single file, Python stdlib only (needs SQLite with FTS5 — stock CPython builds
have it). `--json` on any command gives machine-readable output.

`log` accepts the content as trailing words, a quoted string, or stdin (`-` or no
content). argparse fills the optional content positional *before* it reads later
options, so words after `-k/-t` end up as "unknown" extras — `main` reattaches
them. For the same reason `--resolves/-r` takes one value (comma list allowed)
and repeats, instead of `nargs="+"`, which would swallow the content.

`log` inserts the line and closes its `--resolves` items in one transaction: an
unknown id rolls both back.

```python tangle:~/.claude/plugins/worklog/bin/worklog
#!/usr/bin/env python3
"""worklog: durable session/task/workspace/log memory for Claude sessions."""

import argparse
import json
import os
import socket
import sqlite3
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

SESSION_STATUS = ("open", "paused", "done", "archived")
TASK_STATUS = ("todo", "active", "blocked", "done")
LOG_KINDS = ("note", "decision", "blocker", "next", "done", "ref")
PREFIX = {"session": "S", "task": "T", "log": "L", "workspace": "W"}


def db_path():
    if os.environ.get("WORKLOG_DB"):
        return Path(os.environ["WORKLOG_DB"]).expanduser()
    base = os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share"
    return Path(base) / "worklog" / "worklog.db"


# --- schema -----------------------------------------------------------------

MIGRATIONS = [
    """
    CREATE TABLE sessions (
      id INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      share_context INTEGER NOT NULL DEFAULT 0,
      summary TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE tasks (
      id INTEGER PRIMARY KEY,
      session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'todo',
      summary TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE workspaces (
      id INTEGER PRIMARY KEY,
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      path TEXT NOT NULL,
      repo_remote TEXT,
      branch TEXT,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (task_id, path)
    );
    CREATE TABLE logs (
      id INTEGER PRIMARY KEY,
      session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      task_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
      kind TEXT NOT NULL DEFAULT 'note',
      topic TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      claude_session TEXT,
      host TEXT,
      resolved_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX logs_session ON logs(session_id, created_at);
    CREATE INDEX logs_task ON logs(task_id, created_at);
    CREATE INDEX tasks_session ON tasks(session_id);

    CREATE VIRTUAL TABLE search_fts USING fts5(
      entity UNINDEXED, ref_id UNINDEXED, session_id UNINDEXED,
      title, topic, content, tokenize = 'porter unicode61'
    );

    CREATE TRIGGER sessions_ai AFTER INSERT ON sessions BEGIN
      INSERT INTO search_fts(entity, ref_id, session_id, title, topic, content)
      VALUES ('session', new.id, new.id, new.title, '', new.summary);
    END;
    CREATE TRIGGER sessions_au AFTER UPDATE OF title, summary ON sessions BEGIN
      UPDATE search_fts SET title = new.title, content = new.summary
      WHERE entity = 'session' AND ref_id = new.id;
    END;
    CREATE TRIGGER sessions_ad AFTER DELETE ON sessions BEGIN
      DELETE FROM search_fts WHERE entity = 'session' AND ref_id = old.id;
    END;

    CREATE TRIGGER tasks_ai AFTER INSERT ON tasks BEGIN
      INSERT INTO search_fts(entity, ref_id, session_id, title, topic, content)
      VALUES ('task', new.id, new.session_id, new.title, '', new.summary);
    END;
    CREATE TRIGGER tasks_au AFTER UPDATE OF title, summary ON tasks BEGIN
      UPDATE search_fts SET title = new.title, content = new.summary
      WHERE entity = 'task' AND ref_id = new.id;
    END;
    CREATE TRIGGER tasks_ad AFTER DELETE ON tasks BEGIN
      DELETE FROM search_fts WHERE entity = 'task' AND ref_id = old.id;
    END;

    CREATE TRIGGER logs_ai AFTER INSERT ON logs BEGIN
      INSERT INTO search_fts(entity, ref_id, session_id, title, topic, content)
      VALUES ('log', new.id, new.session_id, '', new.topic, new.content);
    END;
    CREATE TRIGGER logs_au AFTER UPDATE OF topic, content ON logs BEGIN
      UPDATE search_fts SET topic = new.topic, content = new.content
      WHERE entity = 'log' AND ref_id = new.id;
    END;
    CREATE TRIGGER logs_ad AFTER DELETE ON logs BEGIN
      DELETE FROM search_fts WHERE entity = 'log' AND ref_id = old.id;
    END;
    """,
    # 2: where a log was written (for `claude --resume`), what closed an open
    # item, and enough workspace context to explain a missing folder.
    """
    ALTER TABLE logs ADD COLUMN cwd TEXT;
    ALTER TABLE logs ADD COLUMN resolved_by INTEGER
      REFERENCES logs(id) ON DELETE SET NULL;
    ALTER TABLE workspaces ADD COLUMN host TEXT;
    ALTER TABLE workspaces ADD COLUMN main_path TEXT;
    CREATE INDEX logs_claude ON logs(claude_session, created_at);
    """,
]


def connect(path=None):
    path = Path(path) if path else db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    migrate(conn)
    return conn


def migrate(conn):
    version = conn.execute("PRAGMA user_version").fetchone()[0]
    for i, sql in enumerate(MIGRATIONS[version:], start=version + 1):
        with conn:
            conn.executescript(sql)
            conn.execute(f"PRAGMA user_version = {i}")


# --- helpers ----------------------------------------------------------------


class UserError(Exception):
    pass


def parse_id(value, kind):
    """Accept '12' or 'S12' (prefix case-insensitive) for the given kind."""
    s = str(value).strip()
    p = PREFIX[kind]
    if s[:1].upper() == p:
        s = s[1:]
    if not s.isdigit():
        raise UserError(f"invalid {kind} id: {value!r} (expected {p}<n>)")
    return int(s)


def parse_ref(value):
    """Parse 'S12' or 'T34' → (kind, id). Bare numbers are rejected."""
    s = str(value).strip()
    for kind in ("session", "task"):
        if s[:1].upper() == PREFIX[kind] and s[1:].isdigit():
            return kind, int(s[1:])
    raise UserError(f"expected S<n> or T<n>, got {value!r}")


def fmt_id(kind, n):
    return f"{PREFIX[kind]}{n}"


def get_session(conn, sid):
    row = conn.execute("SELECT * FROM sessions WHERE id = ?", (sid,)).fetchone()
    if not row:
        raise UserError(f"no such session: {fmt_id('session', sid)}")
    return row


def get_task(conn, tid):
    row = conn.execute("SELECT * FROM tasks WHERE id = ?", (tid,)).fetchone()
    if not row:
        raise UserError(f"no such task: {fmt_id('task', tid)}")
    return row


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


def git(path, *args):
    try:
        out = subprocess.run(
            ["git", "-C", str(path), *args],
            capture_output=True,
            text=True,
            timeout=5,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    return out.stdout.strip() if out.returncode == 0 else None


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


def current_branch(p):
    return git(p, "symbolic-ref", "--short", "-q", "HEAD") or git(
        p, "rev-parse", "--short", "HEAD"
    )


def hostname():
    return socket.gethostname()


def local_ts(ts, seconds=False):
    """Stored UTC 'YYYY-MM-DD HH:MM:SS' → local time for display."""
    if not ts:
        return ""
    t = datetime.fromisoformat(ts).replace(tzinfo=timezone.utc).astimezone()
    return t.strftime("%Y-%m-%d %H:%M:%S" if seconds else "%Y-%m-%d %H:%M")


def claude_session_id():
    return os.environ.get("CLAUDE_CODE_SESSION_ID") or os.environ.get(
        "CLAUDE_SESSION_ID"
    )


def find_transcript(session_id):
    """Claude Code keeps transcripts at <config>/projects/<encoded cwd>/<id>.jsonl."""
    base = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude")
    return next(iter((base / "projects").glob(f"*/{session_id}.jsonl")), None)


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


def touch(conn, session_id=None, task_id=None):
    if task_id:
        conn.execute(
            "UPDATE tasks SET updated_at = datetime('now') WHERE id = ?", (task_id,)
        )
        session_id = session_id or get_task(conn, task_id)["session_id"]
    if session_id:
        conn.execute(
            "UPDATE sessions SET updated_at = datetime('now') WHERE id = ?",
            (session_id,),
        )


def out(args, data, text):
    if args.json:
        print(json.dumps(data, indent=2, default=str))
    else:
        print(text)


def rowdict(row, kind=None):
    d = dict(row)
    if kind:
        d["ref"] = fmt_id(kind, d["id"])
    return d


# --- session ----------------------------------------------------------------


def cmd_session_new(conn, args):
    with conn:
        cur = conn.execute(
            "INSERT INTO sessions(title, share_context, summary) VALUES (?, ?, ?)",
            (args.title, int(args.share), args.summary or ""),
        )
    row = get_session(conn, cur.lastrowid)
    out(args, rowdict(row, "session"), fmt_id("session", row["id"]))


def cmd_session_ls(conn, args):
    sql = "SELECT s.*, (SELECT count(*) FROM tasks t WHERE t.session_id = s.id) AS ntasks FROM sessions s"
    params = []
    if args.status:
        sql += " WHERE status = ?"
        params.append(args.status)
    elif not args.all:
        sql += " WHERE status IN ('open', 'paused')"
    sql += " ORDER BY updated_at DESC, id DESC"
    rows = conn.execute(sql, params).fetchall()
    lines = [
        f"{fmt_id('session', r['id']):<6} {r['status']:<8} {local_ts(r['updated_at'])}  "
        f"{r['title']}  ({r['ntasks']} tasks{', shared' if r['share_context'] else ''})"
        for r in rows
    ]
    out(args, [rowdict(r, "session") for r in rows], "\n".join(lines) or "(none)")


def cmd_session_show(conn, args):
    sid = parse_id(args.id, "session")
    s = get_session(conn, sid)
    tasks = conn.execute(
        "SELECT * FROM tasks WHERE session_id = ? ORDER BY id", (sid,)
    ).fetchall()
    data = rowdict(s, "session")
    data["tasks"] = [rowdict(t, "task") for t in tasks]
    lines = [
        f"{fmt_id('session', sid)} [{s['status']}] {s['title']}",
        f"share_context: {bool(s['share_context'])}  updated: {local_ts(s['updated_at'])}",
    ]
    if s["summary"]:
        lines.append(f"summary: {s['summary']}")
    for t in tasks:
        lines.append(f"  {fmt_id('task', t['id']):<6} {t['status']:<8} {t['title']}")
    out(args, data, "\n".join(lines))


def cmd_session_set(conn, args):
    sid = parse_id(args.id, "session")
    s = get_session(conn, sid)
    if args.status == "done" and s["status"] != "done":
        guard_done(conn, fmt_id("session", sid), args.force)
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
    sets.append("updated_at = datetime('now')")
    with conn:
        conn.execute(
            f"UPDATE sessions SET {', '.join(sets)} WHERE id = ?", (*params, sid)
        )
    out(args, rowdict(get_session(conn, sid), "session"), fmt_id("session", sid))


# --- task -------------------------------------------------------------------


def cmd_task_add(conn, args):
    sid = parse_id(args.session, "session")
    get_session(conn, sid)
    with conn:
        cur = conn.execute(
            "INSERT INTO tasks(session_id, title, status, summary) VALUES (?, ?, ?, ?)",
            (sid, args.title, args.status, args.summary or ""),
        )
        touch(conn, session_id=sid)
    row = get_task(conn, cur.lastrowid)
    out(args, rowdict(row, "task"), fmt_id("task", row["id"]))


def cmd_task_ls(conn, args):
    sql = "SELECT t.*, s.title AS session_title FROM tasks t JOIN sessions s ON s.id = t.session_id"
    params, where = [], []
    if args.session:
        where.append("t.session_id = ?")
        params.append(parse_id(args.session, "session"))
    if args.status:
        where.append("t.status = ?")
        params.append(args.status)
    elif not args.all:
        where.append("t.status != 'done'")
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += " ORDER BY t.updated_at DESC, t.id DESC"
    rows = conn.execute(sql, params).fetchall()
    lines = [
        f"{fmt_id('task', r['id']):<6} {r['status']:<8} {fmt_id('session', r['session_id']):<6} {r['title']}"
        for r in rows
    ]
    out(args, [rowdict(r, "task") for r in rows], "\n".join(lines) or "(none)")


def cmd_task_set(conn, args):
    tid = parse_id(args.id, "task")
    t = get_task(conn, tid)
    if args.status == "done" and t["status"] != "done":
        guard_done(conn, fmt_id("task", tid), args.force)
    sets, params = [], []
    for col in ("title", "status", "summary"):
        v = getattr(args, col)
        if v is not None:
            sets.append(f"{col} = ?")
            params.append(v)
    if not sets:
        raise UserError("nothing to set")
    sets.append("updated_at = datetime('now')")
    with conn:
        conn.execute(f"UPDATE tasks SET {', '.join(sets)} WHERE id = ?", (*params, tid))
        touch(conn, task_id=tid)
    out(args, rowdict(get_task(conn, tid), "task"), fmt_id("task", tid))


# --- workspace --------------------------------------------------------------


def cmd_ws_add(conn, args):
    tid = parse_id(args.task, "task")
    get_task(conn, tid)
    ws = detect_workspace(args.path or os.getcwd())
    with conn:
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
            {**ws, "task_id": tid, "note": args.note or ""},
        )
        touch(conn, task_id=tid)
    row = conn.execute(
        "SELECT * FROM workspaces WHERE task_id = ? AND path = ?", (tid, ws["path"])
    ).fetchone()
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
    with conn:
        cur = conn.execute("DELETE FROM workspaces WHERE id = ?", (wid,))
    if not cur.rowcount:
        raise UserError(f"no such workspace: {fmt_id('workspace', wid)}")
    out(args, {"deleted": fmt_id("workspace", wid)}, f"deleted {fmt_id('workspace', wid)}")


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


# --- log --------------------------------------------------------------------


def cmd_log(conn, args):
    kind, n = parse_ref(args.ref)
    if kind == "task":
        t = get_task(conn, n)
        sid, tid = t["session_id"], n
    else:
        get_session(conn, n)
        sid, tid = n, None
    content = read_content(args.content)
    closes = [parse_id(i, "log") for i in args.resolves or []]
    with conn:
        cur = conn.execute(
            """INSERT INTO logs(session_id, task_id, kind, topic, content,
                                claude_session, host, cwd)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                sid,
                tid,
                args.kind,
                args.topic or "",
                content,
                args.claude_session or claude_session_id(),
                hostname(),
                os.getcwd(),
            ),
        )
        resolve_logs(conn, closes, by=cur.lastrowid)
        touch(conn, session_id=sid, task_id=tid)
    row = conn.execute("SELECT * FROM logs WHERE id = ?", (cur.lastrowid,)).fetchone()
    text = fmt_id("log", row["id"])
    if closes:
        text += " (resolves " + " ".join(fmt_id("log", i) for i in closes) + ")"
    out(args, rowdict(row, "log"), text)


def resolve_logs(conn, ids, by=None):
    """Close open items; `by` is the log that closed them. Already-closed
    items keep their original resolver."""
    for lid in ids:
        if lid == by:
            raise UserError(f"{fmt_id('log', lid)} cannot resolve itself")
        cur = conn.execute(
            """UPDATE logs SET resolved_at = datetime('now'), resolved_by = ?
               WHERE id = ? AND resolved_at IS NULL""",
            (by, lid),
        )
        if not cur.rowcount and not conn.execute(
            "SELECT 1 FROM logs WHERE id = ?", (lid,)
        ).fetchone():
            raise UserError(f"no such log: {fmt_id('log', lid)}")


def cmd_log_rm(conn, args):
    lid = parse_id(args.id, "log")
    with conn:
        cur = conn.execute("DELETE FROM logs WHERE id = ?", (lid,))
    if not cur.rowcount:
        raise UserError(f"no such log: {fmt_id('log', lid)}")
    out(args, {"deleted": fmt_id("log", lid)}, f"deleted {fmt_id('log', lid)}")


def cmd_move(conn, args):
    """Carry log lines (typically open items) to another task or session. The
    source scope keeps a note pointing to where they went."""
    kind, n = parse_ref(args.to)
    if kind == "task":
        sid, tid = get_task(conn, n)["session_id"], n
    else:
        get_session(conn, n)
        sid, tid = n, None
    target = fmt_id(kind, n)
    ids = [parse_id(i, "log") for i in args.ids]
    moved = []
    with conn:
        for lid in ids:
            r = conn.execute("SELECT * FROM logs WHERE id = ?", (lid,)).fetchone()
            if not r:
                raise UserError(f"no such log: {fmt_id('log', lid)}")
            if (r["session_id"], r["task_id"]) == (sid, tid):
                continue
            conn.execute(
                "UPDATE logs SET session_id = ?, task_id = ? WHERE id = ?",
                (sid, tid, lid),
            )
            # search_fts carries session_id for `search --session`; the update
            # trigger only tracks topic/content.
            conn.execute(
                "UPDATE search_fts SET session_id = ? WHERE entity = 'log' AND ref_id = ?",
                (sid, lid),
            )
            conn.execute(
                """INSERT INTO logs(session_id, task_id, kind, topic, content,
                                    claude_session, host, cwd)
                   VALUES (?, ?, 'note', ?, ?, ?, ?, ?)""",
                (r["session_id"], r["task_id"], r["topic"],
                 f"Moved {fmt_id('log', lid)} [{r['kind']}] to {target}: {r['content']}",
                 claude_session_id(), hostname(), os.getcwd()),
            )
            touch(conn, session_id=r["session_id"], task_id=r["task_id"])
            moved.append(fmt_id("log", lid))
        touch(conn, session_id=sid, task_id=tid)
    out(args, {"moved": moved, "to": target},
        f"moved {' '.join(moved)} → {target}" if moved else "(nothing to move)")


def cmd_resolve(conn, args):
    ids = [parse_id(i, "log") for i in args.ids]
    by = parse_id(args.by, "log") if args.by else None
    with conn:
        resolve_logs(conn, ids, by=by)
    refs = [fmt_id("log", i) for i in ids]
    out(args, {"resolved": refs}, "resolved " + " ".join(refs))


def fmt_log(r):
    scope = fmt_id("task", r["task_id"]) if r["task_id"] else fmt_id("session", r["session_id"])
    topic = f" #{r['topic']}" if r["topic"] else ""
    done = ""
    if r["resolved_at"]:
        done = f" (resolved by {fmt_id('log', r['resolved_by'])})" if r["resolved_by"] else " (resolved)"
    return f"- {fmt_id('log', r['id'])} {local_ts(r['created_at'])} {scope} [{r['kind']}]{topic} {r['content']}{done}"


# --- search / here ----------------------------------------------------------


def fts_query(q):
    """Quote each whitespace token unless the user wrote FTS syntax."""
    if any(c in q for c in '"*():') or any(
        w in q.split() for w in ("AND", "OR", "NOT", "NEAR")
    ):
        return q
    return " ".join('"' + t.replace('"', '""') + '"' for t in q.split())


def cmd_search(conn, args):
    sql = """SELECT entity, ref_id, session_id,
                    snippet(search_fts, -1, '[', ']', '…', 12) AS snip,
                    bm25(search_fts, 0, 0, 0, 5.0, 2.0, 1.0) AS score
             FROM search_fts WHERE search_fts MATCH ?"""
    params = [fts_query(args.query)]
    if args.session:
        sql += " AND session_id = ?"
        params.append(parse_id(args.session, "session"))
    sql += " ORDER BY score LIMIT ?"
    params.append(args.limit)
    try:
        rows = conn.execute(sql, params).fetchall()
    except sqlite3.OperationalError as e:
        raise UserError(f"bad search query: {e}")
    data = [
        {
            "ref": fmt_id(r["entity"], int(r["ref_id"])),
            "session": fmt_id("session", int(r["session_id"])),
            "snippet": r["snip"],
        }
        for r in rows
    ]
    lines = [f"{d['ref']:<7} ({d['session']}) {d['snippet']}" for d in data]
    out(args, data, "\n".join(lines) or "(no matches)")


def cmd_here(conn, args):
    cwd = Path(args.path or os.getcwd()).expanduser().resolve()
    hits = here_rows(conn, cwd)
    data = [
        {
            "session": fmt_id("session", r["session_id"]),
            "session_title": r["session_title"],
            "session_status": r["session_status"],
            "task": fmt_id("task", r["task_id"]),
            "task_title": r["task_title"],
            "task_status": r["task_status"],
            "workspace": fmt_id("workspace", r["id"]),
            "path": r["path"],
        }
        for r in hits
    ]
    lines = [
        f"{d['session']} [{d['session_status']}] {d['session_title']} → "
        f"{d['task']} [{d['task_status']}] {d['task_title']}  ({d['path']})"
        for d in data
    ]
    out(args, data, "\n".join(lines) or f"(nothing registered for {cwd})")


def here_rows(conn, cwd):
    """Workspaces matching cwd: same folder (or parent), or same remote+branch."""
    try:
        info = detect_workspace(cwd)
    except UserError:
        info = {"repo_remote": None, "branch": None}
    rows = conn.execute(
        """SELECT w.*, t.title AS task_title, t.status AS task_status,
                  s.id AS session_id, s.title AS session_title, s.status AS session_status
           FROM workspaces w JOIN tasks t ON t.id = w.task_id
           JOIN sessions s ON s.id = t.session_id
           ORDER BY s.updated_at DESC"""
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


# --- status -----------------------------------------------------------------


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


def session_status(conn, s, focus_task=None, stale_days=7, here_ids=()):
    """Overview of one session: counts, tasks, workspaces (live + git) and
    warnings about state that has drifted from the log."""
    sid = s["id"]
    tasks = conn.execute(
        "SELECT * FROM tasks WHERE session_id = ? ORDER BY id", (sid,)
    ).fetchall()
    if focus_task:
        tasks = [t for t in tasks if t["id"] == focus_task["id"]]
    open_rows = conn.execute(
        """SELECT * FROM logs WHERE session_id = ? AND kind IN ('next', 'blocker')
           AND resolved_at IS NULL ORDER BY id""",
        (sid,),
    ).fetchall()
    last_log = conn.execute(
        "SELECT max(created_at) FROM logs WHERE session_id = ?", (sid,)
    ).fetchone()[0]
    claude = claude_sessions(conn, "session_id = ?", (sid,))
    warnings = []
    task_data = []
    counts = {}
    for t in tasks:
        tid, tref = t["id"], fmt_id("task", t["id"])
        counts[t["status"]] = counts.get(t["status"], 0) + 1
        mine = [r for r in open_rows if r["task_id"] == tid]
        nexts = [r for r in mine if r["kind"] == "next"]
        blockers = [r for r in mine if r["kind"] == "blocker"]
        if t["status"] == "active" and not nexts:
            warnings.append(f"{tref} active but no open next step")
        if t["status"] == "blocked" and not blockers:
            warnings.append(f"{tref} blocked but no open blocker logged")
        if t["status"] == "done" and mine:
            refs = " ".join(fmt_id("log", r["id"]) for r in mine)
            warnings.append(f"{tref} done but has open items: {refs}")
        wss = []
        for w in conn.execute(
            "SELECT * FROM workspaces WHERE task_id = ? ORDER BY id", (tid,)
        ):
            live = workspace_status(w)
            g = git_state(w)
            wref = fmt_id("workspace", w["id"])
            if live.startswith("MISSING") or live.startswith("now on"):
                warnings.append(f"{wref} ({tref}) {live}")
            if t["status"] == "done" and g and (g["dirty"] or g["ahead"]):
                warnings.append(f"{wref} ({tref}) task done but {fmt_git(g)}")
            wss.append({**rowdict(w, "workspace"), "live": live, "git": g})
        task_data.append(
            {
                **rowdict(t, "task"),
                "open_items": [rowdict(r, "log") for r in mine],
                "blockers": [r["content"] for r in blockers],
                "workspaces": wss,
            }
        )
    if s["status"] == "open":
        last = last_log or s["updated_at"]
        age = datetime.now(timezone.utc) - datetime.fromisoformat(last).replace(
            tzinfo=timezone.utc
        )
        if age.days >= stale_days:
            warnings.append(f"stale: no log for {age.days}d")
    return {
        **rowdict(s, "session"),
        "here": sid in here_ids,
        "task_counts": counts,
        "open_items": len(open_rows),
        "last_log_at": last_log,
        "last_claude_session": claude[0] if claude else None,
        "tasks": task_data,
        "warnings": warnings,
    }


def fmt_status(d):
    counts = ", ".join(f"{n} {st}" for st, n in sorted(d["task_counts"].items()))
    ntasks = sum(d["task_counts"].values())
    L = [
        f"{d['ref']} [{d['status']}] {d['title']}{'  ← here' if d['here'] else ''}",
        f"  updated {ago(d['updated_at'])} · {ntasks} task{'s' * (ntasks != 1)}"
        + (f" ({counts})" if counts else "")
        + f" · {d['open_items']} open · last log {ago(d['last_log_at'])}"
        + (" · shared" if d["share_context"] else ""),
    ]
    c = d["last_claude_session"]
    if c:
        L.append(f"  Claude: {c['id']} ({c['where']}, {ago(c['last_at'])})")
    for w in d["warnings"]:
        L.append(f"  ! {w}")
    for t in d["tasks"]:
        line = f"  {t['ref']:<5} [{t['status']}] {t['title']} · updated {ago(t['updated_at'])}"
        if t["open_items"]:
            line += f" · {len(t['open_items'])} open"
        L.append(line)
        for b in t["blockers"]:
            L.append(f"        blocker: {b}")
        for w in t["workspaces"]:
            g = fmt_git(w["git"])
            L.append(
                f"        {w['ref']:<4} {w['kind']} {w['path']}"
                + (f" [{w['branch']}]" if w["branch"] else "")
                + f" — {w['live']}"
                + (f" · {g}" if g else "")
            )
    return "\n".join(L)


def cmd_status(conn, args):
    here_ids = {r["session_id"] for r in here_rows(conn, Path(os.getcwd()).resolve())}
    if args.ref:
        s, focus_task, _, _ = log_scope(conn, args.ref)
        sessions = [(s, focus_task)]
    else:
        sql = "SELECT * FROM sessions"
        if not args.all:
            sql += " WHERE status IN ('open', 'paused')"
        rows = conn.execute(sql + " ORDER BY updated_at DESC, id DESC").fetchall()
        # current folder's sessions first, otherwise most recently touched
        rows.sort(key=lambda r: r["id"] not in here_ids)
        sessions = [(r, None) for r in rows]
    data = [
        session_status(conn, s, ft, args.stale_days, here_ids) for s, ft in sessions
    ]
    out(args, data, "\n\n".join(fmt_status(d) for d in data) or "(no open sessions)")


# --- finish -----------------------------------------------------------------


def default_branch(p):
    """origin's default branch as 'origin/<name>', if known."""
    head = git(p, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")
    if head:
        return head
    for b in ("origin/main", "origin/master"):
        if git(p, "rev-parse", "--verify", "-q", b):
            return b
    return None


def finish_checks(conn, ref):
    """What stands between S<n>/T<n> and `done`: (blocks, warnings).

    Blocks: open next/blocker items, unfinished tasks (session only),
    uncommitted or unpushed work in a workspace. Warnings: no upstream, not
    merged into origin's default branch, workspace missing or switched.
    """
    kind, n = parse_ref(ref)
    if kind == "task":
        t = get_task(conn, n)
        tasks = [t]
        items = conn.execute(
            """SELECT * FROM logs WHERE task_id = ? AND kind IN ('next', 'blocker')
               AND resolved_at IS NULL ORDER BY id""",
            (n,),
        ).fetchall()
    else:
        get_session(conn, n)
        tasks = conn.execute(
            "SELECT * FROM tasks WHERE session_id = ? ORDER BY id", (n,)
        ).fetchall()
        items = conn.execute(
            """SELECT * FROM logs WHERE session_id = ? AND kind IN ('next', 'blocker')
               AND resolved_at IS NULL ORDER BY id""",
            (n,),
        ).fetchall()
    blocks, warnings = [], []
    for r in items:
        blocks.append(f"{fmt_id('log', r['id'])} open {r['kind']}: {r['content']}")
    if kind == "session":
        for t in tasks:
            if t["status"] != "done":
                blocks.append(f"{fmt_id('task', t['id'])} still {t['status']}: {t['title']}")
    seen = set()
    for t in tasks:
        for w in conn.execute(
            "SELECT * FROM workspaces WHERE task_id = ? ORDER BY id", (t["id"],)
        ):
            if w["path"] in seen:
                continue
            seen.add(w["path"])
            wref = fmt_id("workspace", w["id"])
            live = workspace_status(w)
            if live != "ok":
                warnings.append(f"{wref} {w['path']}: {live}")
            g = git_state(w)
            if not g:
                continue
            if g["dirty"]:
                blocks.append(f"{wref} {w['path']}: {g['dirty']} uncommitted file(s)")
            if g["ahead"]:
                blocks.append(f"{wref} {w['path']}: {g['ahead']} unpushed commit(s)")
            if not g["upstream"]:
                warnings.append(f"{wref} {w['path']}: branch has no upstream")
            base = default_branch(Path(w["path"]))
            if base and git(Path(w["path"]), "rev-parse", "--abbrev-ref", "HEAD") != base.split("/", 1)[1]:
                merged = subprocess.run(
                    ["git", "-C", w["path"], "merge-base", "--is-ancestor", "HEAD", base],
                    capture_output=True,
                ).returncode == 0
                if not merged:
                    warnings.append(f"{wref} {w['path']}: HEAD not merged into {base}")
    return blocks, warnings


def guard_done(conn, ref, force):
    """Refuse to mark ref done while finish_checks blocks, unless forced."""
    blocks, _ = finish_checks(conn, ref)
    if blocks and not force:
        raise UserError(
            f"cannot mark {ref} done:\n"
            + "\n".join(f"  ✗ {b}" for b in blocks)
            + "\nfix these, use `worklog finish`, or pass --force"
        )


def cmd_finish(conn, args):
    kind, n = parse_ref(args.ref)
    ref = fmt_id(kind, n)
    blocks, warnings = finish_checks(conn, ref)
    ok = not blocks
    data = {"ref": ref, "ok": ok, "blocks": blocks, "warnings": warnings,
            "finished": False}
    lines = [f"finish {ref}: " + ("ready" if ok else f"{len(blocks)} blocking")]
    lines += [f"  ✗ {b}" for b in blocks] + [f"  ! {w}" for w in warnings]
    if args.dry_run or (blocks and not args.force):
        if blocks and not args.dry_run:
            out(args, data, "\n".join(lines))
            raise UserError("not finished: fix the ✗ items or pass --force")
        out(args, data, "\n".join(lines))
        return
    content = args.summary or f"Finished {ref}"
    if blocks:
        content += " [forced past: " + "; ".join(blocks) + "]"
    with conn:
        if kind == "task":
            task_ids = [n]
            sid = get_task(conn, n)["session_id"]
        else:
            sid = n
            task_ids = [r["id"] for r in conn.execute(
                "SELECT id FROM tasks WHERE session_id = ? AND status != 'done'", (n,)
            )]
        cur = conn.execute(
            """INSERT INTO logs(session_id, task_id, kind, topic, content,
                                claude_session, host, cwd)
               VALUES (?, ?, 'done', 'finish', ?, ?, ?, ?)""",
            (sid, n if kind == "task" else None, content, claude_session_id(),
             hostname(), os.getcwd()),
        )
        for tid in task_ids:
            conn.execute(
                "UPDATE tasks SET status = 'done', updated_at = datetime('now') WHERE id = ?",
                (tid,),
            )
        if kind == "task" and args.summary:
            conn.execute("UPDATE tasks SET summary = ? WHERE id = ?", (args.summary, n))
        if kind == "session":
            conn.execute(
                "UPDATE sessions SET status = 'done', updated_at = datetime('now') WHERE id = ?",
                (n,),
            )
        touch(conn, session_id=sid)
    data.update(finished=True, log=fmt_id("log", cur.lastrowid),
                tasks_done=[fmt_id("task", t) for t in task_ids])
    lines.append(
        f"{ref} done · {fmt_id('log', cur.lastrowid)}"
        + (f" · tasks {' '.join(data['tasks_done'])} done" if kind == "session" and task_ids else "")
        + (" · FORCED" if blocks else "")
    )
    out(args, data, "\n".join(lines))


# --- resume -----------------------------------------------------------------


def log_scope(conn, ref):
    """Resolve S<n>/T<n> → (session, focus_task, where-sql, params).

    In scope: the whole session, or the focus task + session-level logs
    (+ sibling tasks when share_context).
    """
    kind, n = parse_ref(ref)
    focus_task = get_task(conn, n) if kind == "task" else None
    sid = focus_task["session_id"] if focus_task else n
    s = get_session(conn, sid)
    if focus_task and not s["share_context"]:
        return s, focus_task, "session_id = ? AND (task_id IS NULL OR task_id = ?)", (
            sid,
            focus_task["id"],
        )
    return s, focus_task, "session_id = ?", (sid,)


def claude_sessions(conn, scope_sql, scope_params):
    """Claude sessions that wrote logs in scope, newest first, each with the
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
        transcript = find_transcript(d["id"])
        d["transcript"] = str(transcript) if transcript else None
        if transcript:
            d["cwd"] = transcript_cwd(transcript) or d["cwd"]
            d["where"] = "local"
        elif d["host"] and d["host"] != hostname():
            d["where"] = f"host {d['host']}"
        else:
            d["where"] = "transcript missing"
        d["command"] = (
            f"cd {d['cwd']} && claude --resume {d['id']}" if d["cwd"] else
            f"claude --resume {d['id']}"
        )
        result.append(d)
    return result


def cmd_claude(conn, args):
    _, _, scope_sql, params = log_scope(conn, args.ref)
    sessions = claude_sessions(conn, scope_sql, params)
    if args.last:
        local = [d for d in sessions if d["where"] == "local"]
        if not local:
            raise UserError(f"no resumable Claude session on this host for {args.ref}")
        out(args, local[0], local[0]["command"])
        return
    lines = []
    for d in sessions:
        lines.append(
            f"{d['id']}  {local_ts(d['last_at'])}  {d['nlogs']} logs  "
            f"{d['host'] or '?'}:{d['cwd'] or '?'}  ({d['where']})"
        )
        lines.append(f"  {d['command']}")
    out(args, sessions, "\n".join(lines) or "(no Claude sessions recorded)")


def cmd_resume(conn, args):
    s, focus_task, scope_sql, scope_params = log_scope(conn, args.ref)
    sid = s["id"]
    tasks = conn.execute(
        "SELECT * FROM tasks WHERE session_id = ? ORDER BY id", (sid,)
    ).fetchall()
    ws_by_task = {}
    for w in conn.execute(
        """SELECT w.* FROM workspaces w JOIN tasks t ON t.id = w.task_id
           WHERE t.session_id = ? ORDER BY w.id""",
        (sid,),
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

    data = {
        "session": rowdict(s, "session"),
        "focus_task": fmt_id("task", focus_task["id"]) if focus_task else None,
        "tasks": [
            {
                **rowdict(t, "task"),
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

    L = [f"# {fmt_id('session', sid)}: {s['title']}", ""]
    L.append(
        f"status: {s['status']} · share_context: {bool(s['share_context'])} · "
        f"updated: {local_ts(s['updated_at'])}"
    )
    if claude:
        c = claude[0]
        L.append(
            f"last Claude session: {c['id']} ({c['host'] or '?'}:{c['cwd'] or '?'},"
            f" {c['where']}) · all: `worklog claude {args.ref}`"
        )
    if focus_task:
        L.append(f"focus: {fmt_id('task', focus_task['id'])} {focus_task['title']}")
    if s["summary"]:
        L += ["", s["summary"]]
    L += ["", "## Tasks", ""]
    for t in tasks:
        mark = " ←" if focus_task and t["id"] == focus_task["id"] else ""
        L.append(f"### {fmt_id('task', t['id'])} [{t['status']}] {t['title']}{mark}")
        if t["summary"]:
            L.append(t["summary"])
        for w in ws_by_task.get(t["id"], []):
            L.append("- " + fmt_workspace(w, live=True))
        L.append("")
    if open_items:
        L += ["## Open next steps / blockers", ""]
        L += [fmt_log(r) for r in open_items]
        L.append("")
    L += [f"## Recent log (last {len(recent)})", ""]
    L += [fmt_log(r) for r in recent] or ["(empty)"]
    out(args, data, "\n".join(L).rstrip())


# --- cli --------------------------------------------------------------------


def build_parser():
    p = argparse.ArgumentParser(
        prog="worklog",
        description="Durable session/task/workspace/log memory. "
        "IDs: S<n> session, T<n> task, W<n> workspace, L<n> log.",
    )
    p.add_argument("--json", action="store_true", help="machine-readable output")
    p.add_argument("--db", help="database path (default: $WORKLOG_DB or XDG data dir)")
    sub = p.add_subparsers(dest="cmd", required=True)

    # session
    ps = sub.add_parser("session", help="manage sessions").add_subparsers(
        dest="sub", required=True
    )
    x = ps.add_parser("new", help="create session")
    x.add_argument("title")
    x.add_argument("--share", action="store_true", help="tasks share log context")
    x.add_argument("--summary")
    x.set_defaults(fn=cmd_session_new)
    x = ps.add_parser("ls", help="list sessions (open/paused by default)")
    x.add_argument("--status", choices=SESSION_STATUS)
    x.add_argument("--all", action="store_true")
    x.set_defaults(fn=cmd_session_ls)
    x = ps.add_parser("show", help="show session and its tasks")
    x.add_argument("id")
    x.set_defaults(fn=cmd_session_show)
    x = ps.add_parser("set", help="update session fields")
    x.add_argument("id")
    x.add_argument("--title")
    x.add_argument("--status", choices=SESSION_STATUS)
    x.add_argument("--summary")
    x.add_argument("--share", action=argparse.BooleanOptionalAction, default=None)
    x.add_argument("--force", action="store_true", help="mark done despite finish checks")
    x.set_defaults(fn=cmd_session_set)

    # task
    pt = sub.add_parser("task", help="manage tasks").add_subparsers(
        dest="sub", required=True
    )
    x = pt.add_parser("add", help="add task to session")
    x.add_argument("session")
    x.add_argument("title")
    x.add_argument("--status", choices=TASK_STATUS, default="todo")
    x.add_argument("--summary")
    x.set_defaults(fn=cmd_task_add)
    x = pt.add_parser("ls", help="list tasks (not done by default)")
    x.add_argument("session", nargs="?")
    x.add_argument("--status", choices=TASK_STATUS)
    x.add_argument("--all", action="store_true")
    x.set_defaults(fn=cmd_task_ls)
    x = pt.add_parser("set", help="update task fields")
    x.add_argument("id")
    x.add_argument("--title")
    x.add_argument("--status", choices=TASK_STATUS)
    x.add_argument("--summary")
    x.add_argument("--force", action="store_true", help="mark done despite finish checks")
    x.set_defaults(fn=cmd_task_set)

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
    x.set_defaults(fn=cmd_ws_rm)

    # log
    x = sub.add_parser("log", help="append log line to session (S<n>) or task (T<n>)")
    x.add_argument("ref")
    x.add_argument("content", nargs="*", help="text, or '-' / omitted to read stdin")
    x.add_argument("--kind", "-k", choices=LOG_KINDS, default="note")
    x.add_argument("--topic", "-t")
    x.add_argument(
        "--resolves", "-r", action="append", type=lambda v: v.split(","),
        metavar="L<n>[,L<n>]", help="open items this line closes (repeatable)",
    )
    x.add_argument(
        "--claude-session",
        help="Claude session id (default $CLAUDE_CODE_SESSION_ID)",
    )
    x.set_defaults(fn=cmd_log)
    x = sub.add_parser("log-rm", help="delete log line")
    x.add_argument("id")
    x.set_defaults(fn=cmd_log_rm)

    x = sub.add_parser("resolve", help="close next/blocker log lines")
    x.add_argument("ids", nargs="+")
    x.add_argument("--by", metavar="L<n>", help="log line that closed them")
    x.set_defaults(fn=cmd_resolve)

    x = sub.add_parser("claude", help="Claude sessions that logged here + resume command")
    x.add_argument("ref", help="S<n> or T<n>")
    x.add_argument(
        "--last", action="store_true",
        help="print only the resume command of the newest session on this host",
    )
    x.set_defaults(fn=cmd_claude)

    x = sub.add_parser("search", help="full-text search (FTS5)")
    x.add_argument("query")
    x.add_argument("--session")
    x.add_argument("--limit", type=int, default=20)
    x.set_defaults(fn=cmd_search)

    x = sub.add_parser("here", help="sessions/tasks registered for cwd")
    x.add_argument("path", nargs="?")
    x.set_defaults(fn=cmd_here)

    x = sub.add_parser("status", help="overview: open sessions, tasks, workspaces, warnings")
    x.add_argument("ref", nargs="?", help="S<n> or T<n> (default: all open sessions)")
    x.add_argument("--all", action="store_true", help="include done/archived sessions")
    x.add_argument(
        "--stale-days", type=int, default=7,
        help="warn when an open session has no log for this long (default 7)",
    )
    x.set_defaults(fn=cmd_status)

    x = sub.add_parser("finish", help="mark task/session done after checks")
    x.add_argument("ref", help="S<n> or T<n>")
    x.add_argument("--summary", help="outcome; logged as the final done line")
    x.add_argument("--dry-run", action="store_true", help="only show the checks")
    x.add_argument("--force", action="store_true", help="finish despite blocking checks")
    x.set_defaults(fn=cmd_finish)

    x = sub.add_parser("move", help="move log lines to another task/session")
    x.add_argument("ids", nargs="+", metavar="L<n>")
    x.add_argument("--to", required=True, metavar="T<n>|S<n>")
    x.set_defaults(fn=cmd_move)

    x = sub.add_parser("resume", help="context bundle for session or task")
    x.add_argument("ref", help="S<n> or T<n>")
    x.add_argument("--logs", type=int, default=30, help="recent log lines")
    x.set_defaults(fn=cmd_resume)

    x = sub.add_parser("path", help="print database path")
    x.set_defaults(fn=lambda conn, args: print(args.db or db_path()))
    return p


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
        args.fn(conn, args)
    except UserError as e:
        print(f"worklog: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

## Skills

Skills call the CLI relative to their own folder, which Claude Code substitutes
for `${CLAUDE_SKILL_DIR}`; that works wherever the plugin cache puts the plugin.

### Reference skill

Model-invocable: lets Claude log or look things up when asked mid-conversation
("note that in the worklog").

```md tangle:~/.claude/plugins/worklog/skills/worklog/SKILL.md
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
```

### Start

```md tangle:~/.claude/plugins/worklog/skills/start/SKILL.md
---
name: start
description: >-
  Start a new worklog session for the current work: create session + first task,
  register the current folder as a workspace. MANUAL TRIGGER ONLY.
disable-model-invocation: true
argument-hint: "[title]"
---

# Start a worklog session

CLI: `python3 "${CLAUDE_SKILL_DIR}/../../bin/worklog"` — written `wl` below.

1. Run `wl here`. If this folder already belongs to an open session, show it and
   ask whether to resume that (→ `/worklog:resume S<n>`) or start a new one.
2. Title: use `$ARGUMENTS`; if empty, propose one from the conversation and
   confirm with the user.
3. `wl session new "<title>" --summary "<one-line goal>"` → `S<n>`.
   Ask about `--share` only if the user describes several related tasks.
4. `wl task add S<n> "<first task>" --status active` → `T<n>`. If the user
   already listed several tasks, add each.
5. `wl ws add T<n>` for the current folder (plus any other folders/repos the user
   named).
6. If the conversation already holds decisions or next steps, log them
   (`wl log T<n> -k decision|next ...`).
7. Report the IDs in one short block, e.g. `S4 Auth migration · T9 Backend (active)
   · W12 ~/dev/api [feat/oidc]`, and mention `/worklog:checkpoint` to save
   progress and `/worklog:resume S<n>` to continue later.
```

### Resume

Claude's working folder is fixed at launch. Workspaces outside it need
`/add-dir <path>` before Claude can edit files there, so the skill points that
out instead of `cd`-ing around.

```md tangle:~/.claude/plugins/worklog/skills/resume/SKILL.md
---
name: resume
description: >-
  Resume earlier work from the worklog: load a session/task's context (tasks,
  workspaces, open next steps, recent log) into this conversation. MANUAL TRIGGER
  ONLY.
disable-model-invocation: true
argument-hint: "[S<n> | T<n> | search text]"
---

# Resume from worklog

CLI: `python3 "${CLAUDE_SKILL_DIR}/../../bin/worklog"` — written `wl` below.

1. Pick the target from `$ARGUMENTS`:
   * `S<n>` / `T<n>` → use it.
   * Other text → `wl search "<text>"`; pick the obvious session, or ask.
   * Empty → `wl here` then `wl session ls`. One clear match in this folder →
     use it; otherwise list the candidates and ask.
2. Run `wl resume <ref>` and read the whole output — it is the memory.
3. Check workspaces in the output:
   * `on host <h>` → the folder lives on another machine; match by remote here.
   * `MISSING — recreate: …` → a removed worktree; offer to run the command.
   * `MISSING` → tell the user; the folder was moved or removed.
   * `now on <branch>` → note the mismatch; ask before switching branches.
   * Path outside this session's working directory → suggest `/add-dir <path>`.
   * `last Claude session:` → mention it; the user can reopen the old
     conversation with `worklog claude <ref> --last` (prints the command).
4. Reply briefly:
   * Goal (session title/summary) and task statuses.
   * Open next steps / blockers, in order.
   * Last decisions that matter for continuing.
   * Proposed next action, and which task it belongs to.
   Ask which task to continue if more than one is active.
5. From here on, use this session/task for `/worklog:checkpoint` and for any
   logging the user asks for.
```

### Status

Read-only overview, so it is model-invocable: Claude may run it for "what am I
working on?" without being asked to use the worklog. Unlike resume it does not
load the log into context; it shows state and what has drifted.

```md tangle:~/.claude/plugins/worklog/skills/status/SKILL.md
---
name: status
description: >-
  Overview of worklog state: open sessions, task statuses, open item counts,
  workspaces (live path/branch check, uncommitted/unpushed git state), last
  Claude session, and warnings about drift. Use when the user asks what they are
  working on, what is open/in progress/unpushed across sessions, or for the
  state of a worklog session or task. Read-only.
argument-hint: "[S<n> | T<n>] [--all]"
---

# Worklog status

CLI: `python3 "${CLAUDE_SKILL_DIR}/../../bin/worklog"` — written `wl` below.

1. Run `wl status $ARGUMENTS` (no argument → all open/paused sessions; the
   current folder's session is marked `← here` and listed first).
2. Show it compactly:
   * Warnings (`!` lines) first, grouped by session.
   * Then per session: status, task counts, open items, last log/Claude
     session; tasks with status and workspaces with their git state.
   Keep the IDs; drop nothing that is a warning.
3. For each warning, suggest the fix, do not apply it:
   * `active but no open next step` → `/worklog:checkpoint`, or log a `next`.
   * `done but has open items` → `wl log T<n> -k done -r L<n> …` or `wl resolve`.
   * `blocked but no open blocker` → log the blocker, or `wl task set`.
   * `MISSING` / `now on <branch>` / `task done but … uncommitted|unpushed` →
     name the folder and the git action needed.
   * `stale` → resume it (`/worklog:resume S<n>`) or `wl session set --status
     paused|done`.
4. Never write to the worklog here; that is checkpoint's job.
```

### Finish

Manual only: it changes state and needs judgment about what happens to open
items. The checks themselves live in the CLI (`finish`, and `set --status done`),
so they hold whoever calls them.

```md tangle:~/.claude/plugins/worklog/skills/finish/SKILL.md
---
name: finish
description: >-
  Close a worklog task or session: final checkpoint, check for open items,
  unfinished tasks and unlanded git work, settle each, then mark done with an
  outcome. MANUAL TRIGGER ONLY.
disable-model-invocation: true
argument-hint: "[S<n> | T<n>]"
---

# Finish a worklog task or session

CLI: `python3 "${CLAUDE_SKILL_DIR}/../../bin/worklog"` — written `wl` below.

1. Target: `$ARGUMENTS`, else the session/task from an earlier start/resume in
   this conversation, else `wl here`. Still unclear → ask.
2. Save the conversation first: follow `/worklog:checkpoint` for the target
   (distil decisions/outcomes, close handled items with `-k done -r L<n>`).
3. `wl finish <ref> --dry-run`. `✗` lines block, `!` lines only warn.
4. Settle each `✗` with the user, one question for all of them:
   * open item finished → `wl log T<n> -k done -r L<n> "<outcome>"`.
   * open item dropped → `wl resolve L<n>`.
   * open item carries over → `wl move L<n>... --to T<m>|S<m>` (create the
     target with `wl task add` / `wl session new` if needed).
   * task still open (session finish) → finish it (`wl finish T<n>`), or move
     its items and finish it.
   * uncommitted / unpushed → name the folder and the git step (commit, push,
     PR). Do not run git unless the user asks.
   Mention `!` warnings (no upstream, not merged, missing) but do not block.
5. Re-run `wl finish <ref> --dry-run` until it says `ready`.
6. `wl finish <ref> --summary "<one-line outcome>"`. Use `--force` only when the
   user explicitly accepts the remaining `✗` items; it records them in the log.
7. Report: what was resolved/moved, final log ID, and what is now done.
```

### Checkpoint

```md tangle:~/.claude/plugins/worklog/skills/checkpoint/SKILL.md
---
name: checkpoint
description: >-
  Save progress from this conversation into the worklog: decisions, outcomes,
  next steps, blockers, task status and touched workspaces. MANUAL TRIGGER ONLY.
disable-model-invocation: true
argument-hint: "[S<n> | T<n>]"
---

# Checkpoint to worklog

CLI: `python3 "${CLAUDE_SKILL_DIR}/../../bin/worklog"` — written `wl` below.

1. Target: `$ARGUMENTS`, else the session/task from an earlier `/worklog:start` or
   `/worklog:resume` in this conversation, else `wl here`. Still unclear → ask.
   Do not create sessions here; point to `/worklog:start`.
2. Run `wl resume <ref> --logs 50` so you do not duplicate what is stored and know
   the open items.
3. From the conversation since the last checkpoint, distil log lines (one fact
   each, self-contained, with file/branch/PR names):
   * `decision` — what was chosen and why.
   * `done` — finished outcomes.
   * `next` — concrete next actions still open.
   * `blocker` — what waits on whom/what.
   * `ref` — links, paths, commands worth finding again.
   Skip chatter, dead ends that taught nothing, and secrets.
4. Write them with `wl log T<n> -k <kind> -t <topic> "<content>"` (session-level
   facts on `S<n>`). Several tasks touched → log on each.
5. Close open `next`/`blocker` items that are now handled: the `done` line for
   the outcome carries `-r L<n>[,L<n>]`. Items dropped without an outcome →
   `wl resolve L<n>`. Check the resume output for items finished earlier in
   this conversation, not only by the last step.
6. Update state: `wl task set T<n> --status ... --summary "<current state>"` and
   add new tasks (`wl task add`) the work spawned. The summary says where the
   task stands; do not copy open `next` items into it (they go stale there).
7. `wl ws add T<n> <path>` for folders/repos/worktrees worked in that are not yet
   registered.
8. Show a compact list of what was written (IDs + one line each).
```

## Tests

`python3 -m unittest ~/dev/dotfiles/dist/claude/plugins/worklog/tests/test_worklog.py`

Each test uses a throwaway database. The workspace test builds a real git repo and
worktree in a temp folder; the Claude-session test fakes a transcript under a temp
`CLAUDE_CONFIG_DIR`.

```python tangle:~/.claude/plugins/worklog/tests/test_worklog.py
"""Tests for bin/worklog. Run: python3 -m unittest <path>/tests/test_worklog.py"""

import contextlib
import importlib.machinery
import importlib.util
import io
import json
import subprocess
import tempfile
import unittest
import unittest.mock
from pathlib import Path

BIN = Path(__file__).resolve().parent.parent / "bin" / "worklog"
_loader = importlib.machinery.SourceFileLoader("worklog", str(BIN))
_spec = importlib.util.spec_from_loader("worklog", _loader)
wl = importlib.util.module_from_spec(_spec)
_loader.exec_module(wl)


class WorklogTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.db = str(self.dir / "wl.db")

    def tearDown(self):
        self.tmp.cleanup()

    def run_cli(self, *argv, ok=True):
        buf, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(err):
            rc = wl.main(["--db", self.db, *argv])
        if ok:
            self.assertEqual(rc, 0, err.getvalue())
        return buf.getvalue().strip()

    def js(self, *argv):
        return json.loads(self.run_cli("--json", *argv))

    def seed(self):
        self.run_cli("session", "new", "Auth migration", "--summary", "Move to OIDC")
        self.run_cli("task", "add", "S1", "Backend", "--status", "active")
        self.run_cli("task", "add", "S1", "Frontend")

    def test_ids_and_listing(self):
        self.seed()
        self.assertEqual(self.run_cli("task", "add", "s1", "Docs"), "T3")
        sessions = self.js("session", "ls")
        self.assertEqual([s["ref"] for s in sessions], ["S1"])
        self.run_cli("session", "set", "S1", "--status", "done", "--force")
        self.assertEqual(self.js("session", "ls"), [])
        self.assertEqual(len(self.js("session", "ls", "--all")), 1)

    def test_errors(self):
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(wl.main(["--db", self.db, "task", "add", "S9", "x"]), 1)
            with self.assertRaises(SystemExit):
                wl.main(["--db", self.db, "task", "ls", "--bogus"])

    def test_log_trailing_words_after_options(self):
        self.seed()
        self.run_cli("log", "T1", "-k", "decision", "-t", "jwt", "Use", "RS256")
        log = self.js("resume", "T1")["recent_logs"][0]
        self.assertEqual(
            (log["kind"], log["topic"], log["content"]), ("decision", "jwt", "Use RS256")
        )

    def test_search_tracks_updates_and_deletes(self):
        self.seed()
        self.run_cli("log", "T1", "JWKS caching")
        self.assertEqual(self.js("search", "jwks")[0]["ref"], "L1")
        self.assertEqual(self.js("search", "oidc")[0]["ref"], "S1")
        self.run_cli("task", "set", "T2", "--title", "Login page")
        self.assertEqual(self.js("search", "login")[0]["ref"], "T2")
        self.assertEqual(self.js("search", "frontend"), [])
        self.run_cli("log-rm", "L1")
        self.assertEqual(self.js("search", "jwks"), [])
        self.assertEqual(self.js("search", "cach*")[0:1], [])

    def test_share_context_scopes_resume(self):
        self.seed()
        self.run_cli("log", "T1", "backend note")
        self.run_cli("log", "T2", "-k", "blocker", "frontend blocked")
        self.run_cli("log", "S1", "session note")
        own = {l["content"] for l in self.js("resume", "T1")["recent_logs"]}
        self.assertEqual(own, {"backend note", "session note"})
        self.run_cli("session", "set", "S1", "--share")
        shared = self.js("resume", "T1")
        self.assertEqual([l["ref"] for l in shared["open_items"]], ["L2"])
        # open items are listed once, not again under recent
        self.assertNotIn("L2", [l["ref"] for l in shared["recent_logs"]])

    def test_open_items_close_on_resolve_or_task_done(self):
        self.seed()
        self.run_cli("log", "T1", "-k", "next", "a")
        self.run_cli("log", "T2", "-k", "next", "b")
        self.run_cli("resolve", "L1")
        self.run_cli("task", "set", "T2", "--status", "done", "--force")
        self.assertEqual(self.js("resume", "S1")["open_items"], [])

    def test_log_resolves_links_items(self):
        self.seed()
        self.run_cli("log", "T1", "-k", "next", "a")
        self.run_cli("log", "T1", "-k", "next", "b")
        self.run_cli("log", "T1", "-k", "blocker", "c")
        out = self.run_cli("log", "T1", "-k", "done", "-r", "L1,L2", "did", "a+b")
        self.assertEqual(out, "L4 (resolves L1 L2)")
        r = self.js("resume", "T1")
        self.assertEqual([l["ref"] for l in r["open_items"]], ["L3"])
        by = {l["ref"]: l["resolved_by"] for l in r["recent_logs"]}
        self.assertEqual((by["L1"], by["L2"]), (4, 4))
        self.assertIn("(resolved by L4)", self.run_cli("resume", "T1"))
        # re-resolving keeps the first resolver; unknown ids fail atomically
        self.run_cli("resolve", "L1", "L3", "--by", "L2")
        logs = {l["ref"]: l for l in self.js("resume", "T1")["recent_logs"]}
        self.assertEqual((logs["L1"]["resolved_by"], logs["L3"]["resolved_by"]), (4, 2))
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(
                wl.main(["--db", self.db, "log", "T1", "-k", "done", "-r", "L99", "x"]), 1
            )
        self.assertNotIn("L5", [l["ref"] for l in self.js("resume", "T1")["recent_logs"]])

    def test_claude_session_tracking(self):
        home = self.dir / "claude"
        proj = home / "projects" / "-work"
        proj.mkdir(parents=True)
        (proj / "abc.jsonl").write_text(
            '{"type":"summary"}\n{"cwd":"/work","sessionId":"abc"}\n'
        )
        env = {"CLAUDE_CONFIG_DIR": str(home), "CLAUDE_CODE_SESSION_ID": "abc"}
        self.seed()
        with unittest.mock.patch.dict("os.environ", env):
            self.run_cli("log", "T1", "first")
        with unittest.mock.patch.dict("os.environ", {**env, "CLAUDE_CODE_SESSION_ID": "gone"}):
            self.run_cli("log", "T1", "second")
        with unittest.mock.patch.dict("os.environ", env):
            sessions = self.js("claude", "S1")
            self.assertEqual([s["id"] for s in sessions], ["gone", "abc"])
            self.assertEqual(sessions[0]["where"], "transcript missing")
            self.assertEqual(sessions[1]["cwd"], "/work")
            self.assertEqual(
                self.run_cli("claude", "S1", "--last"), "cd /work && claude --resume abc"
            )
            r = self.js("resume", "T1")
        self.assertEqual(r["last_claude_session"]["id"], "gone")
        self.assertEqual(r["recent_logs"][0]["claude_session"], "abc")
        self.assertTrue(r["recent_logs"][0]["cwd"])

    def test_status_overview_and_warnings(self):
        up = self.dir / "up.git"
        repo = self.dir / "repo"
        repo.mkdir()
        subprocess.run(["git", "init", "-q", "--bare", str(up)], check=True)
        g = ["git", "-c", "user.name=t", "-c", "user.email=t@t", "-C", str(repo)]
        subprocess.run([*g, "init", "-q", "-b", "main"], check=True)
        subprocess.run([*g, "remote", "add", "origin", str(up)], check=True)
        subprocess.run([*g, "commit", "-q", "--allow-empty", "-m", "i"], check=True)
        subprocess.run([*g, "push", "-q", "-u", "origin", "main"], check=True)
        subprocess.run([*g, "commit", "-q", "--allow-empty", "-m", "ii"], check=True)
        (repo / "new.txt").write_text("x")

        self.seed()  # T1 active, T2 todo
        self.run_cli("session", "new", "Other")
        self.run_cli("ws", "add", "T1", str(repo))
        self.run_cli("log", "T1", "-k", "next", "wire it")
        self.run_cli("log", "T2", "-k", "next", "left over")
        self.run_cli("task", "set", "T2", "--status", "done", "--force")
        self.run_cli("task", "add", "S1", "Infra", "--status", "blocked")

        with unittest.mock.patch("os.getcwd", return_value=str(repo)):
            allopen = self.js("status")
        self.assertEqual([(d["ref"], d["here"]) for d in allopen],
                         [("S1", True), ("S2", False)])
        s = allopen[0]
        self.assertEqual(s["task_counts"], {"active": 1, "done": 1, "blocked": 1})
        self.assertEqual(s["open_items"], 2)
        self.assertEqual(
            s["warnings"],
            ["T2 done but has open items: L2", "T3 blocked but no open blocker logged"],
        )
        git = s["tasks"][0]["workspaces"][0]["git"]
        self.assertEqual(
            (git["dirty"], git["upstream"], git["ahead"], git["behind"]), (1, True, 1, 0)
        )

        self.run_cli("task", "set", "T1", "--status", "done", "--force")
        self.run_cli("log", "T1", "-k", "done", "-r", "L1", "wired")
        w = self.js("status", "T1")[0]
        self.assertEqual([t["ref"] for t in w["tasks"]], ["T1"])
        self.assertTrue(
            any(x.startswith("W1 (T1) task done but 1 uncommitted · ↑1 unpushed")
                for x in w["warnings"]), w["warnings"],
        )
        text = self.run_cli("status", "S1")
        self.assertIn("! T3 blocked but no open blocker logged", text)

        conn = wl.connect(self.db)
        with conn:
            conn.execute("UPDATE logs SET created_at = datetime('now', '-10 days')")
        self.assertIn("stale: no log for 10d", self.js("status", "S1")[0]["warnings"])
        self.run_cli("session", "set", "S1", "--status", "done", "--force")
        self.run_cli("session", "set", "S2", "--status", "archived")
        self.assertEqual(self.js("status"), [])
        self.assertEqual(len(self.js("status", "--all")), 2)

    def test_finish_guards_and_force(self):
        up = self.dir / "up.git"
        repo = self.dir / "repo"
        repo.mkdir()
        subprocess.run(["git", "init", "-q", "--bare", "-b", "main", str(up)], check=True)
        g = ["git", "-c", "user.name=t", "-c", "user.email=t@t", "-C", str(repo)]
        subprocess.run([*g, "init", "-q", "-b", "main"], check=True)
        subprocess.run([*g, "remote", "add", "origin", str(up)], check=True)
        subprocess.run([*g, "commit", "-q", "--allow-empty", "-m", "i"], check=True)
        subprocess.run([*g, "push", "-q", "-u", "origin", "main"], check=True)
        subprocess.run([*g, "checkout", "-q", "-b", "feat"], check=True)
        subprocess.run([*g, "commit", "-q", "--allow-empty", "-m", "f"], check=True)
        (repo / "wip.txt").write_text("x")

        self.seed()  # T1 active, T2 todo
        self.run_cli("ws", "add", "T1", str(repo))
        self.run_cli("log", "T1", "-k", "next", "ship it")

        dry = self.js("finish", "T1", "--dry-run")
        self.assertFalse(dry["ok"])
        self.assertEqual(
            [b.split(":")[0] for b in dry["blocks"]],
            ["L1 open next", f"W1 {repo.resolve()}"],
        )
        self.assertIn(f"W1 {repo.resolve()}: branch has no upstream", dry["warnings"])
        self.assertIn(f"W1 {repo.resolve()}: HEAD not merged into origin/main",
                      dry["warnings"])
        # set --status done and finish both refuse; nothing changes
        with contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertEqual(
                wl.main(["--db", self.db, "task", "set", "T1", "--status", "done"]), 1
            )
        self.assertIn("✗ L1 open next: ship it", err.getvalue())
        self.assertEqual(self.run_cli("finish", "T1", ok=False).splitlines()[0],
                         "finish T1: 2 blocking")
        self.assertEqual(self.js("task", "ls", "S1")[-1]["status"], "active")

        # clear the blocks → finish succeeds, logs the outcome
        (repo / "wip.txt").unlink()
        self.run_cli("log", "T1", "-k", "done", "-r", "L1", "shipped")
        r = self.js("finish", "T1", "--summary", "Backend on OIDC")
        self.assertTrue(r["finished"])
        self.assertEqual(r["log"], "L3")
        t1 = [t for t in self.js("task", "ls", "S1", "--all") if t["ref"] == "T1"][0]
        self.assertEqual((t1["status"], t1["summary"]), ("done", "Backend on OIDC"))

        # session: T2 still todo blocks; --force finishes and records why
        blocks = self.js("finish", "S1", "--dry-run")["blocks"]
        self.assertEqual(blocks, ["T2 still todo: Frontend"])
        r = self.js("finish", "S1", "--force", "--summary", "Partial")
        self.assertEqual(r["tasks_done"], ["T2"])
        last = self.js("resume", "S1")["recent_logs"][-1]
        self.assertEqual(last["content"], "Partial [forced past: T2 still todo: Frontend]")
        self.assertEqual(self.js("session", "ls"), [])

    def test_move_carries_open_items(self):
        self.seed()
        self.run_cli("session", "new", "Next sprint")
        self.run_cli("task", "add", "S2", "Leftovers")  # T3
        self.run_cli("log", "T1", "-k", "next", "-t", "api", "refresh tokens")
        self.assertEqual(self.run_cli("move", "L1", "--to", "T3"), "moved L1 → T3")
        self.assertEqual([l["ref"] for l in self.js("resume", "T3")["open_items"]], ["L1"])
        self.assertEqual(self.js("resume", "S1")["open_items"], [])
        note = self.js("resume", "T1")["recent_logs"][-1]
        self.assertEqual(note["content"], "Moved L1 [next] to T3: refresh tokens")
        self.assertEqual(self.js("search", "refresh", "--session", "S2")[0]["ref"], "L1")
        # T1 can now finish
        self.assertTrue(self.js("finish", "T1", "--dry-run")["ok"])

    def test_migration_from_v1(self):
        conn = wl.sqlite3.connect(self.db)
        conn.executescript(wl.MIGRATIONS[0])
        conn.execute("PRAGMA user_version = 1")
        conn.execute("INSERT INTO sessions(title) VALUES ('old')")
        conn.commit()
        conn.close()
        self.run_cli("task", "add", "S1", "t")
        self.run_cli("log", "T1", "-k", "next", "still works")
        self.assertEqual(len(self.js("resume", "S1")["open_items"]), 1)

    def test_migration_idempotent(self):
        self.seed()
        conn = wl.connect(self.db)
        wl.migrate(conn)
        self.assertEqual(
            conn.execute("PRAGMA user_version").fetchone()[0], len(wl.MIGRATIONS)
        )

    def test_workspace_git_detection(self):
        repo = self.dir / "repo"
        repo.mkdir()
        g = ["git", "-c", "user.name=t", "-c", "user.email=t@t", "-C", str(repo)]
        subprocess.run([*g, "init", "-q", "-b", "main"], check=True)
        subprocess.run([*g, "remote", "add", "origin", "git@example:r.git"], check=True)
        subprocess.run([*g, "commit", "-q", "--allow-empty", "-m", "i"], check=True)
        wt = self.dir / "wt"
        subprocess.run([*g, "worktree", "add", "-q", "-b", "feat", str(wt)], check=True)
        plain = self.dir / "plain"
        plain.mkdir()

        self.seed()
        r = self.js("ws", "add", "T1", str(repo))
        self.assertEqual((r["kind"], r["branch"]), ("repo", "main"))
        self.assertEqual(r["repo_remote"], "git@example:r.git")
        self.assertEqual((r["main_path"], r["host"]), (None, wl.hostname()))
        w = self.js("ws", "add", "T1", str(wt), "--note", "feature tree")
        self.assertEqual((w["kind"], w["branch"]), ("worktree", "feat"))
        self.assertEqual(w["main_path"], str(repo.resolve()))
        self.assertEqual(self.js("ws", "add", "T2", str(plain))["kind"], "dir")
        # re-adding upserts instead of duplicating
        self.js("ws", "add", "T1", str(repo))
        self.assertEqual(len(self.js("ws", "ls", "T1")), 2)

        here = self.js("here", str(wt / "."))
        self.assertEqual([h["task"] for h in here], ["T1"])

        subprocess.run([*g, "checkout", "-q", "-b", "other"], check=True)
        plain.rmdir()
        live = {
            w["path"]: w["live"]
            for t in self.js("resume", "S1")["tasks"]
            for w in t["workspaces"]
        }
        self.assertEqual(live[str(repo.resolve())], "now on other")
        self.assertEqual(live[str(wt.resolve())], "ok")
        self.assertEqual(live[str(plain.resolve())], "MISSING")

        # removed worktree → hint to recreate from the main checkout
        subprocess.run([*g, "worktree", "remove", str(wt)], check=True)
        # folder registered on another machine → not reported as missing
        conn = wl.connect(self.db)
        with conn:
            conn.execute("UPDATE workspaces SET host = 'laptop' WHERE kind = 'dir'")
        live = {
            w["path"]: w["live"]
            for t in self.js("resume", "S1")["tasks"]
            for w in t["workspaces"]
        }
        self.assertEqual(
            live[str(wt.resolve())],
            f"MISSING — recreate: git -C {repo.resolve()} worktree add {wt.resolve()} feat",
        )
        self.assertEqual(live[str(plain.resolve())], "on host laptop")


if __name__ == "__main__":
    unittest.main()
```
