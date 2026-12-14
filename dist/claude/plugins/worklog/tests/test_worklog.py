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
