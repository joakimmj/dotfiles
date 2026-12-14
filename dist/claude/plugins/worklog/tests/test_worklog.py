"""Tests for bin/worklog. Run: python3 -m unittest <path>/tests/test_worklog.py"""

import contextlib
import importlib.machinery
import importlib.util
import io
import json
import subprocess
import tempfile
import unittest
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
        self.run_cli("session", "set", "S1", "--status", "done")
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
        self.assertIn("frontend blocked", {l["content"] for l in shared["recent_logs"]})
        self.assertEqual([l["ref"] for l in shared["open_items"]], ["L2"])

    def test_open_items_close_on_resolve_or_task_done(self):
        self.seed()
        self.run_cli("log", "T1", "-k", "next", "a")
        self.run_cli("log", "T2", "-k", "next", "b")
        self.run_cli("resolve", "L1")
        self.run_cli("task", "set", "T2", "--status", "done")
        self.assertEqual(self.js("resume", "S1")["open_items"], [])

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
        w = self.js("ws", "add", "T1", str(wt), "--note", "feature tree")
        self.assertEqual((w["kind"], w["branch"]), ("worktree", "feat"))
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


if __name__ == "__main__":
    unittest.main()
