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
