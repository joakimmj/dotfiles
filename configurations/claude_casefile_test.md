---
created: 2026-12-18
tool: claude
tags: [ai, plugin, casefile, test]
---
<!-- SYNAPSES -->
- **up:** [claude_casefile](claude_casefile.md)
***
<!-- /SYNAPSES -->

# Claude plugin: casefile tests

Run after `make claude`:

```sh
python3 -m unittest ~/dev/dotfiles/dist/claude/plugins/casefile/tests/test_casefile.py
```

Each test uses a throwaway database and clears `$CLAUDE_CODE_SESSION_ID`; a
test picks its caller with `AS, "<id>"` in the arguments, which sets the
variable for that call. Git tests build real repos, worktrees
and bare upstreams in a temp folder; the Claude Code session test fakes a
transcript under a temp `CLAUDE_CONFIG_DIR`. Concurrency tests start real
processes: 8 racing claims (exactly one wins), 8 writers × 50 logs (no
"locked"), 6 parallel first connects. Plan round-trips run the CLI as a process
to compare exact bytes.

```python tangle:~/.claude/plugins/casefile/tests/test_casefile.py
"""Tests for bin/casefile. Run: python3 -m unittest <path>/tests/test_casefile.py"""

import contextlib
import importlib.machinery
import importlib.util
import io
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
import unittest.mock
from pathlib import Path

BIN = Path(__file__).resolve().parent.parent / "bin" / "casefile"
_loader = importlib.machinery.SourceFileLoader("casefile", str(BIN))
_spec = importlib.util.spec_from_loader("casefile", _loader)
cf = importlib.util.module_from_spec(_spec)
_loader.exec_module(cf)

GIT = ["git", "-c", "user.name=t", "-c", "user.email=t@t"]
# In run_cli/fail_cli/js argv, `AS, "x"` runs the command as Claude Code
# session "x" (sets CLAUDE_CODE_SESSION_ID); without it there is no caller.
AS = object()


class CasefileTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.db = str(self.dir / "cf.db")
        # tests choose their caller explicitly (AS / env), never the real session
        self.env = unittest.mock.patch.dict("os.environ", {"CLAUDE_CODE_SESSION_ID": ""})
        self.env.start()

    def tearDown(self):
        self.env.stop()
        self.tmp.cleanup()

    # --- helpers ------------------------------------------------------------

    def call(self, argv):
        """Run in-process → (rc, stdout, stderr); `AS, id` picks the caller."""
        argv, env = list(argv), {}
        if AS in argv:
            i = argv.index(AS)
            env["CLAUDE_CODE_SESSION_ID"] = argv[i + 1]
            del argv[i:i + 2]
        buf, err = io.StringIO(), io.StringIO()
        with unittest.mock.patch.dict("os.environ", env), \
                contextlib.redirect_stdout(buf), contextlib.redirect_stderr(err):
            rc = cf.main(["--db", self.db, *argv])
        self.last_err = err.getvalue()
        return rc, buf.getvalue(), err.getvalue()

    def run_cli(self, *argv, ok=True):
        rc, out, err = self.call(argv)
        if ok:
            self.assertEqual(rc, 0, err)
        return out.strip()

    def fail_cli(self, *argv):
        """Run expecting exit 1; return stderr."""
        rc, out, err = self.call(argv)
        self.assertEqual(rc, 1, out)
        return err

    def js(self, *argv):
        return json.loads(self.run_cli("--json", *argv))

    def proc(self, *argv, stdin=None, env=None):
        """Run the CLI as a real process (exact bytes, real concurrency)."""
        e = {k: v for k, v in os.environ.items() if k != "CLAUDE_CODE_SESSION_ID"}
        e.update(CASEFILE_DB=self.db, **(env or {}))
        return subprocess.run([sys.executable, str(BIN), *argv], input=stdin,
                              capture_output=True, env=e)

    def task(self, ref):
        return [t for t in self.js("task", "ls", "--all") if t["ref"] == ref][0]

    def case(self, ref):
        return [c for c in self.js("case", "ls", "--all") if c["ref"] == ref][0]

    def raw(self):
        return cf.connect(self.db)

    def seed(self):
        """C1 'Auth migration' (no first task), T1 Backend active (claimed by
        'me'), T2 Frontend todo."""
        self.run_cli("case", "new", "Auth migration", "--summary", "Move to OIDC",
                     "--no-task")
        self.run_cli("task", "add", "C1", "Backend")
        self.run_cli("task", "claim", "T1", AS, "me")
        self.run_cli("task", "add", "C1", "Frontend")

    def git_repo(self, name="repo", upstream=False):
        repo = self.dir / name
        repo.mkdir()
        g = [*GIT, "-C", str(repo)]
        subprocess.run([*g, "init", "-q", "-b", "main"], check=True)
        if upstream:
            up = self.dir / f"{name}-up.git"
            subprocess.run(["git", "init", "-q", "--bare", "-b", "main", str(up)], check=True)
            subprocess.run([*g, "remote", "add", "origin", str(up)], check=True)
        else:
            subprocess.run([*g, "remote", "add", "origin", "git@example:r.git"], check=True)
        subprocess.run([*g, "commit", "-q", "--allow-empty", "-m", "i"], check=True)
        if upstream:
            subprocess.run([*g, "push", "-q", "-u", "origin", "main"], check=True)
        return repo, g

    # --- schema -------------------------------------------------------------

    def test_schema_constraints(self):
        self.seed()
        conn = self.raw()
        bad = [
            "INSERT INTO cases(title, status) VALUES ('x', 'done')",
            "INSERT INTO tasks(case_id, title, status) VALUES (1, 'x', 'doing')",
            "INSERT INTO tasks(case_id, title, claimed_by, claimed_at) VALUES (1, 'x', 'a', 'now')",
            "UPDATE tasks SET status = 'done' WHERE id = 1",  # claimed by me
            "INSERT INTO tasks(case_id, title, status, claimed_by) VALUES (1, 'x', 'active', 'a')",
            "INSERT INTO workspaces(task_id, kind, path) VALUES (1, 'folder', '/x')",
            "INSERT INTO logs(case_id, kind, content) VALUES (1, 'idea', 'x')",
            "INSERT INTO logs(case_id, task_id, content) VALUES (1, 99, 'x')",
            "INSERT INTO tasks(case_id, title) VALUES (42, 'orphan')",
        ]
        for sql in bad:
            with self.assertRaises(sqlite3.IntegrityError, msg=sql):
                conn.execute(sql)
        # a task-bound log must sit in that task's case
        conn.execute("INSERT INTO cases(title) VALUES ('other')")  # C2
        with self.assertRaisesRegex(sqlite3.IntegrityError, "does not match"):
            conn.execute("INSERT INTO logs(case_id, task_id, content) VALUES (2, 1, 'x')")
        conn.execute("INSERT INTO logs(case_id, task_id, content) VALUES (1, 1, 'ok')")
        with self.assertRaisesRegex(sqlite3.IntegrityError, "does not match"):
            conn.execute("UPDATE logs SET case_id = 2 WHERE task_id = 1")

    def test_cascade_delete(self):
        self.seed()
        self.run_cli("ws", "add", "T1", str(self.dir))
        self.run_cli("log", "T1", "note")
        conn = self.raw()
        conn.execute("DELETE FROM cases WHERE id = 1")
        for table in ("tasks", "logs", "workspaces"):
            self.assertEqual(conn.execute(f"SELECT count(*) FROM {table}").fetchone()[0], 0)
        self.assertEqual(self.js("search", "Backend"), [])

    def test_updated_at_kept_by_db(self):
        self.seed()
        conn = self.raw()
        stale = "2000-01-01 00:00:00"

        def reset():
            conn.execute("UPDATE tasks SET updated_at = ?", (stale,))
            conn.execute("UPDATE cases SET updated_at = ?", (stale,))

        def bumped():
            t = conn.execute("SELECT updated_at FROM tasks WHERE id = 2").fetchone()[0]
            c = conn.execute("SELECT updated_at FROM cases WHERE id = 1").fetchone()[0]
            return t != stale and c != stale

        steps = [
            ("task", "set", "T2", "--summary", "x"),
            ("task", "claim", "T2", AS, "x"),
            ("log", "T2", "hello"),
            ("ws", "add", "T2", str(self.dir)),
            ("ws", "rm", "W1"),
        ]
        for argv in steps:
            reset()
            self.run_cli(*argv)
            self.assertTrue(bumped(), argv)
        self.run_cli("log", "T2", "-k", "next", "do it")
        reset()
        self.run_cli("resolve", "L2")
        self.assertTrue(bumped(), "resolve")

    def test_migrate_idempotent_and_pragmas(self):
        self.seed()
        conn = self.raw()
        cf.migrate(conn)
        self.assertEqual(conn.execute("PRAGMA user_version").fetchone()[0], len(cf.MIGRATIONS))
        self.assertEqual(conn.execute("PRAGMA busy_timeout").fetchone()[0], 5000)
        self.assertEqual(conn.execute("PRAGMA foreign_keys").fetchone()[0], 1)
        self.assertEqual(conn.execute("PRAGMA journal_mode").fetchone()[0], "wal")

    def test_parallel_first_connect(self):
        procs = [subprocess.Popen(
            [sys.executable, str(BIN), "--db", self.db, "case", "ls"],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE) for _ in range(6)]
        for pr in procs:
            _, err = pr.communicate()
            self.assertEqual(pr.returncode, 0, err)
        self.assertEqual(self.raw().execute("PRAGMA user_version").fetchone()[0], 1)

    # --- CLI basics ---------------------------------------------------------

    def test_version_and_exit_codes(self):
        r = self.proc("--version")
        self.assertEqual(r.returncode, 0)
        self.assertRegex(r.stdout.decode(), r"^casefile \S+")
        self.assertEqual(self.proc("case", "bogus").returncode, 2)
        self.assertEqual(self.proc("task", "set", "T9", "--title", "x").returncode, 1)

    def test_task_ls_mine(self):
        self.seed()  # T1 claimed by me, T2 todo
        self.run_cli("task", "add", "C1", "Infra")
        self.run_cli("task", "claim", "T3", AS, "other")
        self.assertEqual([t["ref"] for t in self.js("task", "ls", "--mine", AS, "me")], ["T1"])
        with unittest.mock.patch.dict("os.environ", {"CLAUDE_CODE_SESSION_ID": "other"}):
            self.assertEqual([t["ref"] for t in self.js("task", "ls", "--mine")], ["T3"])
        self.assertIn("run this inside Claude Code", self.fail_cli("task", "ls", "--mine"))
        self.run_cli("close", "T1", AS, "me")
        self.assertEqual(self.js("task", "ls", "--mine", AS, "me"), [])
        # closing cleared the claim, so not even --all lists it as mine
        self.assertEqual(self.js("task", "ls", "--mine", "--all", AS, "me"), [])

    def test_ids_listing_and_errors(self):
        self.seed()
        self.assertEqual(self.run_cli("task", "add", "c1", "Docs", "--ref", "D-1"),
                         "T3 Docs [todo] · D-1")
        self.assertEqual([c["ref"] for c in self.js("case", "ls")], ["C1"])
        self.assertIn("no such case: C9", self.fail_cli("task", "add", "C9", "x"))

    def test_log_trailing_words_after_options(self):
        self.seed()
        self.run_cli("log", "T1", "-k", "decision", "-t", "jwt", "Use", "RS256")
        log = self.js("resume", "T1")["recent_logs"][0]
        self.assertEqual((log["kind"], log["topic"], log["content"]),
                         ("decision", "jwt", "Use RS256"))

    # --- case new -----------------------------------------------------------

    def test_case_new_creates_claimed_task_and_workspaces(self):
        repo, _ = self.git_repo()
        other = self.dir / "notes"
        other.mkdir()
        r = self.js("case", "new", "Fix login bug", "--summary", "refresh fails",
                    "--ref", "PROJ-42", "--ws", str(repo), "--ws", str(other), AS, "me")
        self.assertEqual((r["case"]["ref"], r["task"]["ref"]), ("C1", "T1"))
        t = r["task"]
        self.assertEqual((t["title"], t["status"], t["claimed_by"], t["external_ref"]),
                         ("Fix login bug", "active", "me", "PROJ-42"))
        self.assertEqual([(w["ref"], w["kind"]) for w in r["workspaces"]],
                         [("W1", "repo"), ("W2", "dir")])
        text = self.run_cli("case", "new", "Docs pass", "--task", "README", "--ws",
                            str(other), AS, "me")
        self.assertTrue(text.startswith("C2 Docs pass · T2 README active (claimed) · W3 "), text)
        self.assertEqual(self.run_cli("case", "new", "Coordinator", "--no-task"), "C3 Coordinator")
        self.assertIn("--no-task cannot", self.fail_cli("case", "new", "x", "--no-task",
                                                        "--ref", "A"))

    def test_case_new_without_caller_leaves_task_unclaimed(self):
        text = self.run_cli("case", "new", "Solo", "--ws", str(self.dir))
        self.assertIn("T1 todo (unclaimed: no Claude Code session id)", text)
        self.assertEqual(self.task("T1")["claimed_by"], None)

    def test_case_new_uses_env_session(self):
        with unittest.mock.patch.dict("os.environ", {"CLAUDE_CODE_SESSION_ID": "sess-1"}):
            self.run_cli("case", "new", "Env", "--ws", str(self.dir))
        self.assertEqual(self.task("T1")["claimed_by"], "sess-1")

    # --- claims ---------------------------------------------------------------

    def test_claim_release_force(self):
        self.seed()  # T1 claimed by me, T2 todo
        self.assertIn("run this inside Claude Code", self.fail_cli("task", "claim", "T2"))
        self.assertIn("T2 Frontend: active, claimed by a since",
                      self.run_cli("task", "claim", "T2", AS, "a"))
        self.run_cli("task", "claim", "T2", AS, "a")  # own claim: no-op
        self.assertIn("T2 Frontend not claimable: active, claimed by a since",
                      self.fail_cli("task", "claim", "T2", AS, "b"))
        self.assertIn("another session's task; task release needs --force",
                      self.fail_cli("task", "release", "T2", AS, "b"))
        self.run_cli("task", "claim", "T2", AS, "b", "--force")
        note = self.js("resume", "T2")["recent_logs"][-1]
        self.assertEqual((note["kind"], note["topic"]), ("note", "claim"))
        self.assertIn("b force-claimed T2 (was active, claimed by a", note["content"])
        self.run_cli("task", "release", "T2", AS, "b")
        t = self.task("T2")
        self.assertEqual((t["status"], t["claimed_by"], t["claimed_at"]), ("todo", None, None))

    def test_claim_status_rules(self):
        self.seed()
        # blocked keeps the claim
        self.run_cli("task", "set", "T1", "--status", "blocked", AS, "me")
        self.assertEqual(self.task("T1")["claimed_by"], "me")
        # unclaimed blocked / active tasks are claimable without --force or note
        self.run_cli("task", "set", "T2", "--status", "blocked")
        self.run_cli("task", "claim", "T2", AS, "x")
        t = self.task("T2")
        self.assertEqual((t["status"], t["claimed_by"]), ("blocked", "x"))
        self.run_cli("task", "add", "C1", "Infra", "--status", "active")  # T3 unclaimed
        self.run_cli("task", "claim", "T3", AS, "y")
        self.assertEqual(self.task("T3")["claimed_by"], "y")
        self.assertNotIn("claim", [l["topic"] for l in self.js("resume", "C1")["recent_logs"]])
        # set --status active claims an unclaimed task for the caller
        self.run_cli("task", "add", "C1", "Ops")  # T4
        self.run_cli("task", "set", "T4", "--status", "active", AS, "z")
        self.assertEqual(self.task("T4")["claimed_by"], "z")
        self.run_cli("task", "add", "C1", "Docs")  # T5: no caller → active, unclaimed
        self.run_cli("task", "set", "T5", "--status", "active")
        self.assertEqual(self.task("T5")["claimed_by"], None)
        self.run_cli("task", "add", "C1", "Perf", "--status", "active", AS, "z")  # T6
        self.assertEqual(self.task("T6")["claimed_by"], "z")
        self.run_cli("task", "add", "C1", "Later", "--status", "blocked", AS, "z")  # T7
        self.assertEqual(self.task("T7")["claimed_by"], None)
        # set --status todo: own claim cleared, foreign refused, forced logged
        self.run_cli("task", "set", "T4", "--status", "todo", AS, "z")
        self.assertEqual(self.task("T4")["claimed_by"], None)
        self.assertIn("another session's task; task set needs --force",
                      self.fail_cli("task", "set", "T3", "--status", "todo", AS, "q"))
        self.run_cli("task", "set", "T3", "--status", "todo", AS, "q", "--force")
        self.assertEqual(self.task("T3")["claimed_by"], None)
        self.assertIn("q changed T3 Infra while claimed by y",
                      self.js("resume", "T3")["recent_logs"][-1]["content"])
        # done clears the claim (close and task set); release refuses done tasks
        self.run_cli("task", "set", "T1", "--status", "active", AS, "me")
        self.run_cli("close", "T1", AS, "me")
        t = self.task("T1")
        self.assertEqual((t["status"], t["claimed_by"], t["claimed_at"]), ("done", None, None))
        # who finished it: the close log line's session
        self.assertEqual(self.js("resume", "T1")["recent_logs"][-1]["claude_session"], "me")
        self.assertIn("is done", self.fail_cli("task", "release", "T1", AS, "me"))
        self.assertIn("not claimable: done", self.fail_cli("task", "claim", "T1", AS, "me"))
        # reopening claims for the caller; set --status done clears again
        self.run_cli("task", "set", "T1", "--status", "active", AS, "me")
        self.assertEqual(self.task("T1")["claimed_by"], "me")
        self.run_cli("task", "set", "T1", "--status", "done", AS, "me")
        self.assertEqual(self.task("T1")["claimed_by"], None)

    def test_claim_guards(self):
        """Other sessions may add to a claimed task, not change it; no caller
        id (a person at a terminal) is not checked."""
        self.seed()  # T1 Backend claimed by me, T2 Frontend todo
        self.run_cli("ws", "add", "T1", str(self.dir), AS, "me")  # W1
        self.run_cli("log", "T1", "-k", "next", "ship", AS, "me")  # L1
        plan = self.dir / "plan.md"
        plan.write_text("p\n")
        refused = [
            (("task", "set", "T1", "--summary", "x"), "task set"),
            (("task", "release", "T1"), "task release"),
            (("resolve", "L1"), "resolve L1"),
            (("log", "T1", "-k", "done", "-r", "L1", "shipped"), "resolve L1"),
            (("move", "L1", "--to", "T2"), "move L1 to T2"),
            (("plan", "set", "T1", "--file", str(plan)), "plan set"),
            (("plan", "clear", "T1"), "plan clear"),
            (("ws", "rm", "W1"), "ws rm W1"),
            (("log-rm", "L1"), "log-rm L1"),
        ]
        nlogs = len(self.js("resume", "T1")["recent_logs"])
        for argv, what in refused:
            err = self.fail_cli(*argv, AS, "other")
            self.assertIn(f"T1 Backend claimed by me since", err, argv)
            self.assertIn(f"{what} needs --force", err, argv)
        self.assertEqual(len(self.js("resume", "T1")["recent_logs"]), nlogs)  # nothing written
        # adding is allowed: log (with a hint), move onto, ws add, task add
        self.assertTrue(self.run_cli("log", "T1", "note from coordinator", AS, "other")
                        .startswith("L2 [note] note from coordinator → T1 Backend"))
        self.assertIn("T1 Backend claimed by me since", self.last_err)
        self.assertIn("logged anyway", self.last_err)
        self.run_cli("log", "T2", "-k", "next", "extra", AS, "other")  # L3 on unclaimed T2
        self.run_cli("move", "L3", "--to", "T1", AS, "other")
        self.run_cli("ws", "add", "T1", str(self.dir), "--note", "n", AS, "other")
        self.run_cli("task", "add", "C1", "Docs", AS, "other")
        # the claimant and the owner (no caller id) are not checked
        self.run_cli("task", "set", "T1", "--summary", "mine", AS, "me")
        self.run_cli("task", "set", "T1", "--summary", "owner")
        self.assertEqual(self.last_err, "")
        # --force goes through and leaves a claim note
        self.run_cli("resolve", "L1", "--force", AS, "other")
        note = self.js("resume", "T1")["recent_logs"][-1]
        self.assertEqual((note["kind"], note["topic"], note["claude_session"]),
                         ("note", "claim", "other"))
        self.assertIn("other changed T1 Backend while claimed by me", note["content"])
        self.assertTrue(note["content"].endswith(": resolve L1"))
        self.assertEqual(self.task("T1")["claimed_by"], "me")  # claim itself untouched

    def test_claim_race_exactly_one_wins(self):
        self.seed()
        self.run_cli("task", "add", "C1", "Contended")  # T3
        procs = [subprocess.Popen(
            [sys.executable, str(BIN), "--db", self.db, "task", "claim", "T3"],
            env={**os.environ, "CLAUDE_CODE_SESSION_ID": f"p{i}"},
            stdout=subprocess.PIPE, stderr=subprocess.PIPE) for i in range(8)]
        results = [(pr.returncode, err.decode())
                   for pr in procs for _, err in [pr.communicate()]]
        self.assertEqual(sorted(rc for rc, _ in results), [0] + [1] * 7)
        self.assertFalse(any("locked" in e for _, e in results), results)
        self.assertTrue(all("not claimable" in e for rc, e in results if rc))

    def test_parallel_writers_no_lock_errors(self):
        self.seed()
        script = (
            "import importlib.machinery, importlib.util, sys\n"
            f"l = importlib.machinery.SourceFileLoader('c', {str(BIN)!r})\n"
            "m = importlib.util.module_from_spec(importlib.util.spec_from_loader('c', l))\n"
            "l.exec_module(m)\n"
            "for j in range(50):\n"
            "    assert m.main(['--db', sys.argv[1], 'log', 'T1', f'w{sys.argv[2]} {j}']) == 0\n"
            "    if j % 10 == 0:\n"
            "        assert m.main(['--db', sys.argv[1], 'task', 'set', 'T2', '--summary', str(j)]) == 0\n"
        )
        procs = [subprocess.Popen([sys.executable, "-c", script, self.db, str(i)],
                                  stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
                 for i in range(8)]
        for pr in procs:
            _, err = pr.communicate()
            self.assertEqual(pr.returncode, 0, err.decode())
            self.assertNotIn(b"locked", err)
        self.assertEqual(self.raw().execute("SELECT count(*) FROM logs").fetchone()[0], 400)

    # --- logs, resolve, move, search -------------------------------------------

    def test_resolve_links_and_open_items(self):
        self.seed()
        self.run_cli("log", "T1", "-k", "next", "a")
        self.run_cli("log", "T1", "-k", "next", "b")
        self.run_cli("log", "T1", "-k", "blocker", "c")
        self.assertEqual(self.run_cli("log", "T1", "-k", "done", "-r", "L1,L2", "did", "a+b"),
                         "L4 [done] did a+b → T1 Backend\n"
                         "  resolves L1 [next] a\n  resolves L2 [next] b")
        r = self.js("resume", "T1")
        self.assertEqual([l["ref"] for l in r["open_items"]], ["L3"])
        self.assertNotIn("L3", [l["ref"] for l in r["recent_logs"]])
        by = {l["ref"]: l["resolved_by"] for l in r["recent_logs"]}
        self.assertEqual((by["L1"], by["L2"]), (4, 4))
        self.assertIn("(resolved by L4)", self.run_cli("resume", "T1"))
        self.assertEqual(self.run_cli("resolve", "L3"), "resolved L3 [blocker] c")  # resolved_at only
        self.assertEqual(self.run_cli("resolve", "L3"), "already resolved L3 [blocker] c")
        self.assertEqual(self.run_cli("log", "T1", "-k", "done", "-r", "L1", "again"),
                         "L5 [done] again → T1 Backend\n  already resolved L1 [next] a")
        l3 = [l for l in self.js("resume", "T1")["recent_logs"] if l["ref"] == "L3"][0]
        self.assertTrue(l3["resolved_at"])
        self.assertIsNone(l3["resolved_by"])
        # unknown id rolls the whole log back
        self.assertIn("no such log", self.fail_cli("log", "T1", "-k", "done", "-r", "L99", "x"))
        self.assertEqual(self.raw().execute("SELECT max(id) FROM logs").fetchone()[0], 5)

    def test_move_and_search_follow(self):
        self.seed()
        self.run_cli("case", "new", "Next sprint", "--no-task")
        self.run_cli("task", "add", "C2", "Leftovers")  # T3
        self.run_cli("log", "T1", "-k", "next", "-t", "api", "refresh tokens")
        self.assertEqual(self.js("search", "refresh", "--case", "C1")[0]["ref"], "L1")
        self.assertEqual(self.run_cli("move", "L1", "--to", "T3"),
                         "moved L1 [next] refresh tokens → T3 Leftovers")
        self.assertEqual([l["ref"] for l in self.js("resume", "T3")["open_items"]], ["L1"])
        self.assertEqual(self.js("resume", "C1")["open_items"], [])
        note = self.js("resume", "T1")["recent_logs"][-1]
        self.assertEqual(note["content"], "Moved L1 [next] to T3: refresh tokens")
        self.assertEqual([d["ref"] for d in self.js("search", "refresh", "--case", "C2")], ["L1"])
        self.assertNotIn("L1", [d["ref"] for d in self.js("search", "refresh", "--case", "C1")])

    def test_external_ref_search_and_output(self):
        self.seed()
        self.run_cli("task", "add", "C1", "Tokens", "--ref", "PROJ-123")  # T3
        self.assertEqual(self.js("search", "PROJ-123")[0]["ref"], "T3")
        self.run_cli("task", "edit", "T1", "--ref", "https://example.org/issues/77")
        self.assertEqual(self.js("search", "77")[0]["ref"], "T1")
        self.assertIn("ref: PROJ-123", self.run_cli("resume", "C1"))
        self.assertIn("ref: PROJ-123", self.run_cli("status", "C1"))
        self.run_cli("task", "set", "T3", "--ref", "")
        self.assertIsNone(self.task("T3")["external_ref"])
        self.assertEqual(self.js("search", "PROJ-123"), [])

    def test_search_tracks_updates_and_deletes(self):
        self.seed()
        self.run_cli("log", "T1", "JWKS caching")
        self.assertEqual(self.js("search", "jwks")[0]["ref"], "L1")
        self.assertEqual(self.js("search", "oidc")[0]["ref"], "C1")
        self.run_cli("task", "set", "T2", "--title", "Login page")
        self.assertEqual(self.js("search", "login")[0]["ref"], "T2")
        self.assertEqual(self.js("search", "frontend"), [])
        self.run_cli("log-rm", "L1")
        self.assertEqual(self.js("search", "jwks"), [])

    def test_share_context_scopes_resume(self):
        self.seed()
        self.run_cli("log", "T1", "backend note")
        self.run_cli("log", "T2", "-k", "blocker", "frontend blocked")
        self.run_cli("log", "C1", "case note")
        own = {l["content"] for l in self.js("resume", "T1")["recent_logs"]}
        self.assertEqual(own, {"backend note", "case note"})
        self.run_cli("case", "set", "C1", "--share")
        self.assertEqual([l["ref"] for l in self.js("resume", "T1")["open_items"]], ["L2"])

    # --- plans ----------------------------------------------------------------

    def test_plan_roundtrip_and_privacy(self):
        self.seed()
        plan = "# Plan SENTINEL-PLAN\n\n- step ünïcode\r\n- two\n\n\n"
        r = self.proc("plan", "set", "T1", stdin=plan.encode())
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.proc("plan", "show", "T1").stdout, plan.encode())
        f = self.dir / "p.md"
        f.write_bytes(b"case plan\n  indented\n")
        self.run_cli("plan", "set", "C1", "--file", str(f), "--note", "drafted")
        self.assertEqual(self.proc("plan", "show", "C1").stdout, f.read_bytes())
        self.assertEqual(self.proc("plan", "set", "T2", stdin=b"  \n").returncode, 1)
        r = self.proc("plan", "show", "T2")
        self.assertEqual((r.returncode, r.stdout, r.stderr), (1, b"", b""))
        logs = [(l["topic"], l["content"]) for l in self.js("resume", "C1")["recent_logs"]]
        self.assertIn(("plan", "plan updated"), logs)
        self.assertIn(("plan", "drafted"), logs)
        for argv in (["resume", "C1"], ["--json", "resume", "C1"], ["status"],
                     ["--json", "status"], ["--json", "task", "ls"],
                     ["--json", "case", "show", "C1"], ["--json", "case", "ls"]):
            text = self.run_cli(*argv)
            self.assertNotIn("SENTINEL-PLAN", text, argv)
            self.assertNotIn("indented", text, argv)
        self.assertIn("plan: yes (updated", self.run_cli("resume", "C1"))
        self.assertIn("casefile plan show T1", self.run_cli("resume", "C1"))
        self.assertTrue(self.js("resume", "C1")["tasks"][0]["has_plan"])
        self.assertEqual(self.run_cli("plan", "clear", "T1"), "T1 Backend: plan cleared")
        self.assertEqual(self.proc("plan", "show", "T1").returncode, 1)

    def test_plan_move_case_to_task_is_exact(self):
        self.run_cli("case", "new", "Fix", AS, "me", "--ws", str(self.dir))
        plan = "step 1\n\n  - keep  spacing \n"
        self.proc("plan", "set", "C1", stdin=plan.encode())
        shown = self.proc("plan", "show", "C1").stdout
        r = self.proc("plan", "set", "T1", "--note", "moved from C1", stdin=shown)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.proc("plan", "show", "T1").stdout, plan.encode())

    # --- single-task cases ------------------------------------------------------

    def test_single_task_collapse(self):
        self.run_cli("case", "new", "Fix login bug", "--ref", "PROJ-42", AS, "me",
                     "--ws", str(self.dir))
        status = self.run_cli("status")
        self.assertTrue(status.startswith("C1/T1 Fix login bug [open · active, claimed]"), status)
        self.assertIn("ref: PROJ-42", status.splitlines()[1])
        self.assertTrue(self.run_cli("resume", "C1").startswith("# C1/T1: Fix login bug"))
        self.run_cli("task", "add", "C1", "Regression test")
        status = self.run_cli("status")
        self.assertTrue(status.startswith("C1 [open] Fix login bug"), status)
        self.assertIn("T2    [todo] Regression test", status)
        self.assertIn("## Tasks", self.run_cli("resume", "C1"))

    # --- close ------------------------------------------------------------------

    def test_close_single_task_case_in_one_step(self):
        self.run_cli("case", "new", "Fix", AS, "me", "--ws", str(self.dir))
        r = self.js("close", "C1", AS, "me", "--summary", "fixed")
        self.assertEqual((r["closed"], r["tasks_done"]), (True, ["T1"]))
        self.assertEqual((self.case("C1")["status"], self.task("T1")["status"],
                          self.task("T1")["claimed_by"]), ("closed", "done", None))
        # sole unclaimed task (no caller id) closes too
        self.run_cli("case", "new", "Solo", "--ws", str(self.dir))
        self.assertEqual(self.js("close", "C2")["tasks_done"], ["T2"])

    def test_close_case_blocks(self):
        self.seed()  # T1 active claimed by me, T2 todo
        self.run_cli("task", "add", "C1", "Infra", "--status", "blocked")  # T3
        self.run_cli("task", "add", "C1", "Ops")  # T4
        self.run_cli("task", "claim", "T4", AS, "other")
        blocks = self.js("close", "C1", "--dry-run", AS, "me")["blocks"]
        self.assertEqual([b.split(":")[0] for b in blocks],
                         ["T2 still todo", "T3 still blocked", "T4 still active"])
        self.assertIn("(claimed by other since", blocks[2])
        # T1 (own, clean) is not listed: it would close with the case
        self.assertIn("not closed", self.fail_cli("close", "C1", AS, "me"))
        self.assertEqual(self.case("C1")["status"], "open")
        # an open item on T1 makes it unclean
        self.run_cli("log", "T1", "-k", "next", "ship")
        blocks = self.js("close", "C1", "--dry-run", AS, "me")["blocks"]
        self.assertEqual(blocks[0], "L1 open next: ship")
        self.assertIn("T1 still active: Backend (claimed by me since", blocks[1])
        r = self.js("close", "C1", "--force", AS, "me", "--summary", "Partial")
        self.assertEqual(r["tasks_done"], ["T1", "T2", "T3", "T4"])
        last = self.js("resume", "C1")["recent_logs"][-1]
        self.assertTrue(last["content"].startswith("Partial [forced past: L1 open next: ship;"))

    def test_close_task_git_and_foreign_claim(self):
        repo, g = self.git_repo(upstream=True)
        subprocess.run([*g, "checkout", "-q", "-b", "feat"], check=True)
        subprocess.run([*g, "commit", "-q", "--allow-empty", "-m", "f"], check=True)
        (repo / "wip.txt").write_text("x")
        self.run_cli("case", "new", "Feat", "--ws", str(repo), AS, "me")
        self.run_cli("log", "T1", "-k", "next", "ship it")
        dry = self.js("close", "T1", "--dry-run", AS, "me")
        self.assertEqual([b.split(":")[0] for b in dry["blocks"]],
                         ["L1 open next", f"W1 {repo.resolve()}"])
        self.assertIn(f"W1 {repo.resolve()}: branch has no upstream", dry["warnings"])
        self.assertIn(f"W1 {repo.resolve()}: HEAD not merged into origin/main", dry["warnings"])
        self.assertIn("✗ L1 open next: ship it",
                      self.fail_cli("task", "set", "T1", "--status", "done", AS, "me"))
        (repo / "wip.txt").unlink()
        self.run_cli("log", "T1", "-k", "done", "-r", "L1", "shipped")
        self.assertIn("T1 Feat claimed by me since",
                      self.js("close", "T1", "--dry-run", AS, "other")["blocks"][0])
        r = self.js("close", "T1", "--summary", "Feature done", AS, "me")
        self.assertTrue(r["closed"])
        self.assertEqual((self.task("T1")["status"], self.task("T1")["summary"]),
                         ("done", "Feature done"))

    def test_case_set_status_rules(self):
        self.seed()
        self.assertIn("casefile close C1", self.fail_cli("case", "set", "C1", "--status", "closed"))
        # archiving never finishes tasks itself: close first
        self.assertIn("only a closed case can be archived",
                      self.fail_cli("case", "set", "C1", "--status", "archived", AS, "me"))
        self.run_cli("close", "C1", "--force", AS, "me")
        self.run_cli("case", "set", "C1", "--status", "archived")
        self.assertEqual(self.case("C1")["status"], "archived")
        self.assertEqual(self.js("case", "ls"), [])

    # --- status, workspaces, Claude sessions ------------------------------------

    def test_status_overview_and_warnings(self):
        repo, g = self.git_repo(upstream=True)
        subprocess.run([*g, "commit", "-q", "--allow-empty", "-m", "ii"], check=True)
        (repo / "new.txt").write_text("x")
        self.seed()
        self.run_cli("case", "new", "Other", "--no-task")
        self.run_cli("ws", "add", "T1", str(repo))
        self.run_cli("log", "T1", "-k", "next", "wire it")
        self.run_cli("log", "T2", "-k", "next", "left over")
        self.run_cli("task", "set", "T2", "--status", "done", "--force")
        self.run_cli("task", "add", "C1", "Infra", "--status", "blocked")
        with unittest.mock.patch("os.getcwd", return_value=str(repo)):
            allopen = self.js("status")
        self.assertEqual([(d["ref"], d["here"]) for d in allopen], [("C1", True), ("C2", False)])
        s = allopen[0]
        self.assertEqual(s["task_counts"], {"active": 1, "done": 1, "blocked": 1})
        self.assertEqual(s["warnings"], ["T2 Frontend: done but has open items: L2 [next] left over",
                                         "T3 Infra: blocked but no open blocker logged"])
        git = s["tasks"][0]["workspaces"][0]["git"]
        self.assertEqual((git["dirty"], git["upstream"], git["ahead"], git["behind"]),
                         (1, True, 1, 0))
        conn = self.raw()
        conn.execute("UPDATE logs SET created_at = datetime('now', '-10 days')")
        self.assertIn("stale: no log for 10d", self.js("status", "C1")[0]["warnings"])
        self.assertEqual(len(self.js("status", "--all")), 2)

    def test_done_task_in_a_folder_another_task_works_in(self):
        repo, g = self.git_repo(upstream=True)
        self.seed()  # T1 active, T2 todo
        self.run_cli("ws", "add", "T1", str(repo))
        self.run_cli("task", "set", "T1", "--status", "done", AS, "me")
        self.run_cli("ws", "add", "T2", str(repo))
        subprocess.run([*g, "checkout", "-q", "-b", "next"], check=True)
        (repo / "new.txt").write_text("x")

        def about_w1():
            return [w for w in self.js("status", "C1")[0]["warnings"] if w.startswith("W1 ")]
        self.assertEqual(len(about_w1()), 2)  # T2 has not started: T1's leftovers
        self.run_cli("task", "claim", "T2", AS, "me")
        self.assertEqual(about_w1(), [])
        self.assertEqual(self.js("status", "T1")[0]["warnings"], [])
        self.run_cli("task", "set", "T2", "--status", "done", "--force", AS, "me")
        self.assertEqual(len(about_w1()), 2)  # nobody works there any more

    def test_task_ls_order(self):
        self.seed()
        self.run_cli("case", "new", "Other", "--task", "Elsewhere")
        self.run_cli("task", "add", "C1", "Docs")
        self.raw().execute("UPDATE cases SET updated_at = '2020-01-01 00:00:00' WHERE id = 2")
        self.run_cli("log", "T2", "touched last")
        self.assertEqual([t["ref"] for t in self.js("task", "ls")], ["T1", "T2", "T4", "T3"])

    def test_workspace_git_detection(self):
        repo, g = self.git_repo()
        wt = self.dir / "wt"
        subprocess.run([*g, "worktree", "add", "-q", "-b", "feat", str(wt)], check=True)
        plain = self.dir / "plain"
        plain.mkdir()
        self.seed()
        r = self.js("ws", "add", "T1", str(repo))
        self.assertEqual((r["kind"], r["branch"], r["main_path"], r["host"]),
                         ("repo", "main", None, cf.hostname()))
        w = self.js("ws", "add", "T1", str(wt), "--note", "feature tree")
        self.assertEqual((w["kind"], w["branch"], w["main_path"]),
                         ("worktree", "feat", str(repo.resolve())))
        self.assertEqual(self.js("ws", "add", "T2", str(plain))["kind"], "dir")
        self.js("ws", "add", "T1", str(repo))  # upsert
        self.assertEqual(len(self.js("ws", "ls", "T1")), 2)
        self.assertEqual([h["task"] for h in self.js("here", str(wt))], ["T1"])
        subprocess.run([*g, "checkout", "-q", "-b", "other"], check=True)
        subprocess.run([*g, "worktree", "remove", str(wt)], check=True)
        self.raw().execute("UPDATE workspaces SET host = 'laptop' WHERE kind = 'dir'")
        plain.rmdir()
        live = {w["path"]: w["live"] for t in self.js("resume", "C1")["tasks"]
                for w in t["workspaces"]}
        self.assertEqual(live[str(repo.resolve())], "now on other")
        self.assertEqual(live[str(wt.resolve())],
                         f"MISSING — recreate: git -C {repo.resolve()} worktree add "
                         f"{wt.resolve()} feat")
        self.assertEqual(live[str(plain.resolve())], "on host laptop")

    def test_claude_session_tracking(self):
        home = self.dir / "claude"
        proj = home / "projects" / "-work"
        proj.mkdir(parents=True)
        (proj / "abc.jsonl").write_text('{"type":"summary"}\n{"cwd":"/work","sessionId":"abc"}\n')
        self.seed()
        env = {"CLAUDE_CONFIG_DIR": str(home), "CLAUDE_CODE_SESSION_ID": "abc"}
        with unittest.mock.patch.dict("os.environ", env):
            self.run_cli("log", "T1", "first")
        with unittest.mock.patch.dict("os.environ", {**env, "CLAUDE_CODE_SESSION_ID": "gone"}):
            self.run_cli("log", "T1", "second")
        with unittest.mock.patch.dict("os.environ", env):
            sessions = self.js("claude", "C1")
            self.assertEqual([s["id"] for s in sessions], ["gone", "abc"])
            self.assertEqual(sessions[0]["where"], "transcript missing")
            self.assertEqual(self.run_cli("claude", "C1", "--last"),
                             "cd /work && claude --resume abc")
            r = self.js("resume", "T1")
        self.assertEqual(r["last_claude_session"]["id"], "gone")
        self.assertEqual(r["recent_logs"][0]["claude_session"], "abc")

    # --- conversations that change id -------------------------------------------

    def transcript(self, sid, *records):
        """Write a transcript: one message, then the given records."""
        proj = self.dir / "claude" / "projects" / "-work"
        proj.mkdir(parents=True, exist_ok=True)
        lines = [{"type": "user", "cwd": "/work", "sessionId": sid}, *records]
        (proj / f"{sid}.jsonl").write_text("".join(json.dumps(r) + "\n" for r in lines))

    @staticmethod
    def moved_to(new):
        return {"type": "continued-in", "continuedInSessionId": new}

    def claude_home(self):
        """Use the temp transcripts for the rest of the test."""
        patch = unittest.mock.patch.dict("os.environ",
                                         {"CLAUDE_CONFIG_DIR": str(self.dir / "claude")})
        patch.start()
        self.addCleanup(patch.stop)

    def test_claim_follows_moved_conversation(self):
        self.claude_home()
        self.seed()  # T1 claimed by me
        since = self.task("T1")["claimed_at"]
        self.transcript("me", self.moved_to("bg1"), {"type": "cost-state"})
        self.transcript("bg1", self.moved_to("bg2"))
        self.transcript("bg2")
        # someone else acting does not move it; a terminal does not either
        self.assertIn("(holder continued in bg2, last active 0m ago)",
                      self.fail_cli("task", "set", "T1", "--summary", "x", AS, "other"))
        self.run_cli("status")
        self.assertEqual(self.task("T1")["claimed_by"], "me")
        # the conversation, two ids later, carries on as the claimant
        self.run_cli("task", "set", "T1", "--summary", "done soon", AS, "bg2")
        t = self.task("T1")
        self.assertEqual((t["claimed_by"], t["claimed_at"]), ("bg2", since))
        notes = [l["content"] for l in self.js("resume", "T1")["recent_logs"]
                 if l["topic"] == "claim"]
        self.assertEqual(notes, ["claim followed its conversation from session me to bg2"])
        self.assertEqual([t["ref"] for t in self.js("task", "ls", "--mine", AS, "bg2")], ["T1"])
        # the id it left is another session from now on
        self.assertIn("another session's task",
                      self.fail_cli("task", "set", "T1", "--summary", "x", AS, "me"))
        self.assertEqual(self.js("close", "T1", AS, "bg2")["closed"], True)

    def test_holder_activity_follows_a_move(self):
        self.claude_home()
        self.seed()  # T1 claimed by me
        self.transcript("me", self.moved_to("bg"))
        self.transcript("bg")
        proj = self.dir / "claude" / "projects" / "-work"
        for sid, minutes in (("me", 120), ("bg", 3)):
            then = time.time() - minutes * 60
            os.utime(proj / f"{sid}.jsonl", (then, then))
        hint = "(holder continued in bg, last active 3m ago)"
        for cmd in (["task", "set", "T1", "--summary", "x"], ["task", "claim", "T1"]):
            with self.subTest(cmd):
                self.assertIn(hint, self.fail_cli(*cmd, AS, "other"))
        for ref in ("T1", "C1"):
            with self.subTest(ref):
                blocks = self.js("close", ref, "--dry-run", AS, "other")["blocks"]
                self.assertTrue(any(hint in b for b in blocks), blocks)

    def test_holder_in_json(self):
        self.claude_home()
        self.seed()  # T1 claimed by me, T2 unclaimed

        def holders():
            status = self.js("status", "C1")[0]["tasks"]
            resume = self.js("resume", "C1")["tasks"]
            self.assertEqual([t["holder"] for t in status], [t["holder"] for t in resume])
            return [t["holder"] for t in status]
        self.assertEqual(holders(), [
            {"session": "me", "continued_in": None, "last_active": None}, None])
        self.transcript("me")
        path = self.dir / "claude" / "projects" / "-work" / "me.jsonl"
        os.utime(path, (1_700_000_000, 1_700_000_000))
        self.assertEqual(holders()[0], {"session": "me", "continued_in": None,
                                        "last_active": "2023-11-14 22:13:20"})
        self.transcript("me", self.moved_to("bg"))
        self.transcript("bg")
        os.utime(path.with_name("bg.jsonl"), (1_700_000_060, 1_700_000_060))
        self.assertEqual(holders()[0], {"session": "bg", "continued_in": "bg",
                                        "last_active": "2023-11-14 22:14:20"})

    def test_move_to_a_session_that_never_started(self):
        self.claude_home()
        self.seed()  # T1 claimed by me
        self.run_cli("log", "T1", "first", AS, "me")
        self.transcript("me", self.moved_to("bg"))  # bg has no transcript
        self.assertEqual(self.js("status", "C1")[0]["tasks"][0]["holder"]["session"], "me")
        self.assertEqual(self.run_cli("claude", "C1", "--last"),
                         "cd /work && claude --resume me")
        self.run_cli("task", "set", "T1", "--summary", "x", AS, "me")
        # its first command may come before its transcript is written
        self.run_cli("task", "set", "T1", "--summary", "y", AS, "bg")
        self.assertEqual(self.task("T1")["claimed_by"], "bg")

    def test_status_leaves_the_git_index_alone(self):
        repo, g = self.git_repo()
        (repo / "a.txt").write_text("x")
        subprocess.run([*g, "add", "a.txt"], check=True)
        self.seed()
        self.run_cli("ws", "add", "T1", str(repo))
        os.utime(repo / "a.txt", (1_700_000_000, 1_700_000_000))  # a plain status would refresh it
        index = repo / ".git" / "index"
        before = index.read_bytes()
        self.js("status", "C1")
        self.assertEqual(index.read_bytes(), before)

    def test_claim_stays_without_proof_of_a_move(self):
        self.claude_home()
        self.seed()  # T1 claimed by me
        msg = {"type": "user", "sessionId": "me"}
        cases = {
            "no transcript": None,
            "fork, both usable": [],
            "used again after the move": [self.moved_to("new"), msg],
            "moved elsewhere": [self.moved_to("third")],
            "circular": [self.moved_to("new")],
            "malformed id": [self.moved_to("*")],
            "no id": [{"type": "continued-in"}],
        }
        for name, records in cases.items():
            self.transcript("new", *([self.moved_to("me")] if name == "circular" else []))
            if records is not None:
                self.transcript("me", *records)
            with self.subTest(name):
                self.assertIn("another session's task",
                              self.fail_cli("task", "set", "T1", "--summary", "x", AS, "new"))
                self.assertEqual(self.task("T1")["claimed_by"], "me")

    def test_claim_move_race_logs_once(self):
        self.claude_home()
        self.seed()
        self.transcript("me", self.moved_to("new"))
        procs = [subprocess.Popen(
            [sys.executable, str(BIN), "--db", self.db, "task", "ls", "--mine"],
            env={**os.environ, "CLAUDE_CODE_SESSION_ID": sid},
            stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            for sid in ["new", "other"] * 4]
        for pr in procs:
            _, err = pr.communicate()
            self.assertEqual(pr.returncode, 0, err)
        self.assertEqual(self.task("T1")["claimed_by"], "new")
        self.assertEqual(self.raw().execute(
            "SELECT count(*) FROM logs WHERE topic = 'claim'").fetchone()[0], 1)

    def test_moved_session_resumes_under_new_id(self):
        self.claude_home()
        self.seed()
        self.run_cli("log", "T1", "first", AS, "me")
        self.transcript("me", self.moved_to("new"))
        self.transcript("new")
        s = self.js("claude", "C1")[0]
        self.assertEqual((s["id"], s["continued_in"], s["where"]),
                         ("me", "new", "continued in new"))
        self.assertEqual(self.run_cli("claude", "C1", "--last"),
                         "cd /work && claude --resume new")


if __name__ == "__main__":
    unittest.main()
```

## Pane tests

For the [pane](claude_casefile_view.md). Claude Code's own test kit loads the mod
without a session; `casefile` and `claude` are stubbed:

```sh
claude plugin test ~/dev/dotfiles/dist/claude/plugins/casefile
```

### Shared case

```ts tangle:~/.claude/plugins/casefile/hooks/fixture.ts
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
```

### Model

```ts tangle:~/.claude/plugins/casefile/hooks/model.test.ts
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
```

### Pane

`world` stands in for Claude Code and both programs, and records what the mod
opens and runs.

```tsx tangle:~/.claude/plugins/casefile/hooks/pane.test.tsx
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
```
