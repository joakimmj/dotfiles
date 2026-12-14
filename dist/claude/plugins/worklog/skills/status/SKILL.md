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
