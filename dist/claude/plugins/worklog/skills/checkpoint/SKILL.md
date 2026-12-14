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
