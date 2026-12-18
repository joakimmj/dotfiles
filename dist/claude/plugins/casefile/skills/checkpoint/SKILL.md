---
name: checkpoint
description: >-
  Save progress from this conversation into the casefile: decisions, outcomes,
  next steps, blockers, task status, plan changes and touched workspaces.
  MANUAL TRIGGER ONLY.
disable-model-invocation: true
argument-hint: "[C<n> | T<n>]"
---

# Checkpoint to the casefile

CLI: `casefile` (on PATH while the plugin is enabled).

Talk to the user in names, with the ID in brackets: "the formatting task
(T2)", "the open item about pushing the branch". Mention log IDs only when the
user has to act on one. The user may describe things in words; map them to
IDs yourself.

1. Target: `$ARGUMENTS`, else the case/task from an earlier `/casefile:open` or
   `/casefile:resume` in this conversation, else the tasks this session has
   claimed (`casefile task ls --mine`), else `casefile here`. Several
   candidates or none → ask. Do not create cases here; point to
   `/casefile:open`.
2. Run `casefile resume <ref> --logs 50` so you do not duplicate what is stored
   and know the open items.
3. From the conversation since the last checkpoint, distil log lines (one fact
   each, self-contained, with file/branch/PR names):
   * `decision` — what was chosen and why.
   * `done` — finished outcomes.
   * `next` — concrete next actions still open.
   * `blocker` — what waits on whom/what.
   * `ref` — links, paths, commands worth finding again.
   Skip chatter, dead ends that taught nothing, and secrets.
4. Write them with `casefile log T<n> -k <kind> -t <topic> "<content>"`
   (case-level facts on `C<n>`). Several tasks touched → log on each.
5. Close open `next`/`blocker` items that are now handled: the `done` line for
   the outcome carries `-r L<n>[,L<n>]`. Items dropped without an outcome →
   `casefile resolve L<n>`. Check the resume output for items finished earlier
   in this conversation, not only by the last step.
6. Update state: `casefile task set T<n> --status ... --summary "<current
   state>"`, and add tasks the work spawned (`casefile task add`). The summary
   says where the task stands; do not copy open `next` items into it.
   * A second task appeared and T1 still carries the case title → suggest a
     specific T1 title and ask.
   * The case plan was really T1's → offer `casefile plan show C1 | casefile
     plan set T1 --note "moved from C1"` plus a new overall plan on C1 (or
     `casefile plan clear C1`). Ask first.
   * A change is refused because another session holds the claim → write
     everything else first, then ask once whether to take the task over: name
     it, the claim age and when the holder was last active (`casefile claude
     T<n>` shows whether it is an earlier session of this case). Yes →
     `casefile task claim T<n> --force`, then redo what was refused. Never
     force unasked.
7. `casefile ws add T<n> <path>` for folders/repos/worktrees worked in that are
   not yet registered.
8. Plan changed in this conversation → `casefile plan set C<n>|T<n> --note
   "<what changed>" <<'EOF'` with the whole current plan … `EOF`. Unchanged →
   skip.
9. Show a compact list of what was written: one line each, kind + content,
   IDs only in brackets.
