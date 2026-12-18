---
name: close
description: >-
  Close a casefile task or case: final checkpoint, check for open items,
  unfinished or foreign-claimed tasks and unlanded git work, settle each, then
  close with an outcome. MANUAL TRIGGER ONLY.
disable-model-invocation: true
argument-hint: "[C<n> | T<n>]"
---

# Close a task or case

CLI: `casefile` (on PATH while the plugin is enabled).

Talk to the user in names, with the ID in brackets: "the formatting task
(T2)", "the open item about pushing the branch". Mention log IDs only when the
user has to act on one. The user may describe things in words; map them to
IDs yourself.

1. Target: `$ARGUMENTS`, else the case/task from an earlier open/resume in this
   conversation, else the tasks this session has claimed (`casefile task ls
   --mine`), else `casefile here`. Several candidates or none → ask. One
   claimed task that is its case's only task → close the case.
2. Save the conversation first: follow `/casefile:checkpoint` for the target
   (distil decisions/outcomes, close handled items with `-k done -r L<n>`).
3. `casefile close <ref> --dry-run`. `✗` lines block, `!` lines only warn.
   Your own clean active tasks (and the sole task of a single-task case) close
   along with the case and are not listed.
4. Settle each `✗` with the user, one question for all of them:
   * open item finished → `casefile log T<n> -k done -r L<n> "<outcome>"`.
   * open item dropped → `casefile resolve L<n>`.
   * open item carries over → `casefile move L<n>... --to T<m>|C<m>` (create
     the target with `casefile task add` / `casefile case new` if needed).
   * task still open → close it (`casefile close T<n>`), or move its items and
     close it.
   * task claimed by another session → say when it was claimed, when the holder
     was last active and whether `casefile claude T<n>` shows an earlier session
     of this case, and ask whether to take it over. Yes → `casefile task claim
     T<n> --force`, then continue. No → that session should close or release it.
   * uncommitted / unpushed → name the folder and the git step (commit, push,
     PR). Do not run git unless the user asks.
   `HEAD not merged` (`!`) does not block, but a closed case is hidden from
   `casefile status`, so a pending merge is easily forgotten. Ask, also when
   the dry run says `ready`:
   * merge/PR first → `casefile log C<n> -k next "Merge <branch> into <base>"`
     (skip if already logged). The case stays open; a task may still close.
     When closing a case, stop here and report it.
   * close anyway (spike, branch-only work) → continue.
   Mention other `!` warnings (no upstream, missing) without asking.
5. Re-run `casefile close <ref> --dry-run` until it says `ready`.
6. `casefile close <ref> --summary "<one-line outcome>"`. Use `--force` only
   when the user explicitly accepts the remaining `✗` items; it records them in
   the log.
7. Report by name: what was resolved/moved and what is now done/closed.
