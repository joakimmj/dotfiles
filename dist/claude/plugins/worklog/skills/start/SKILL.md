---
name: start
description: >-
  Start a new worklog session for the current work: create session + first task,
  register the current folder as a workspace. MANUAL TRIGGER ONLY.
disable-model-invocation: true
argument-hint: "[title]"
---

# Start a worklog session

CLI: `python3 "${CLAUDE_SKILL_DIR}/../../bin/worklog"` — written `wl` below.

1. Run `wl here`. If this folder already belongs to an open session, show it and
   ask whether to resume that (→ `/worklog:resume S<n>`) or start a new one.
2. Title: use `$ARGUMENTS`; if empty, propose one from the conversation and
   confirm with the user.
3. `wl session new "<title>" --summary "<one-line goal>"` → `S<n>`.
   Ask about `--share` only if the user describes several related tasks.
4. `wl task add S<n> "<first task>" --status active` → `T<n>`. If the user
   already listed several tasks, add each.
5. `wl ws add T<n>` for the current folder (plus any other folders/repos the user
   named).
6. If the conversation already holds decisions or next steps, log them
   (`wl log T<n> -k decision|next ...`).
7. Report the IDs in one short block, e.g. `S4 Auth migration · T9 Backend (active)
   · W12 ~/dev/api [feat/oidc]`, and mention `/worklog:checkpoint` to save
   progress and `/worklog:resume S<n>` to continue later.
