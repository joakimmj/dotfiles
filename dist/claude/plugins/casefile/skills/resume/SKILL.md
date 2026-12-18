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
