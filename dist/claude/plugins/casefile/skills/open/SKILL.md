---
name: open
description: >-
  Open a new case for the current work: case + first task (claimed by this
  session) + current folder as workspace, in one step. MANUAL TRIGGER ONLY.
disable-model-invocation: true
argument-hint: "[title]"
---

# Open a case

CLI: `casefile` (on PATH while the plugin is enabled).

Talk to the user in names, with the ID in brackets: "the formatting task
(T2)", "the open item about pushing the branch". Mention log IDs only when the
user has to act on one. The user may describe things in words; map them to
IDs yourself.

1. Run `casefile here`. If this folder already belongs to an open case, show it
   and ask whether to resume that (→ `/casefile:resume C<n>`) or open a new one.
2. Title: use `$ARGUMENTS`; if empty, propose one from the conversation and
   confirm with the user. Goal: one line, from the conversation or asked.
3. Choose the first task from the conversation (no need to classify "simple"):
   * one goal, nothing else named → default: `casefile case new "<title>"
     --summary "<goal>" [--ref <ticket/URL>]` (T1 = case title, claimed).
   * several pieces named → `--task "<the one starting now>"`, then
     `casefile task add C<n> "<other>"` for each (todo, unclaimed).
   * coordinator only ("background sessions will do these") → `--no-task`, then
     `casefile task add` each.
   Extra folders/repos the user named → repeat `--ws <path>` (default: cwd).
4. If the output says `unclaimed: no Claude Code session id`, mention it; the
   task can be claimed later from a Claude Code session with
   `casefile task claim T<n>`.
5. Only if the user gave or approved a plan, store it on the case:
   `casefile plan set C<n> <<'EOF'` … `EOF` (task plans only once there are
   several tasks). Never write one that repeats the tasks, or a spec or other
   document in the repo: it goes stale. Point to the document with `--ref` or
   the case summary instead.
6. If the conversation already holds decisions or next steps, log them
   (`casefile log T<n> -k decision|next ...`).
7. Report the `case new` output line, and mention `/casefile:checkpoint` to save
   progress, `/casefile:resume C<n>` to continue later, `/casefile:close C<n>`
   when done.
