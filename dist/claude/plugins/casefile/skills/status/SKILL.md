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
