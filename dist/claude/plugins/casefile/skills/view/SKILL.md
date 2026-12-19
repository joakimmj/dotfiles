---
name: view
description: Open or close the casefile pane beside the transcript (current case, tasks, who works on them, plans). MANUAL ONLY - the user types /casefile:view.
disable-model-invocation: true
---

# casefile pane

The pane did not open: Claude Code answers this command itself when the plugin's
mod is loaded. Tell the user that mods are off or failed to load in this session
(`/plugin` shows errors; `disableAllHooks` and `--safe-mode` turn mods off), and
offer `/casefile:status` instead. Do nothing else.
