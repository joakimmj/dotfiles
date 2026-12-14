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
