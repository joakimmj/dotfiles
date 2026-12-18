---
created: 2026-06-08
tool: claude
tags: [ai]
---
<!-- SYNAPSES -->
- **down:** [claude_no_fluff](claude_no_fluff.md), [claude_casefile](claude_casefile.md), [claude_scribe](claude_scribe.md)
***
<!-- /SYNAPSES -->

# Claude

<!-- TOC -->
- [Claude](#claude)
  - [Marketplace](#marketplace)
  - [Keybindings](#keybindings)
<!-- /TOC -->

Configuration for [Claude Code](https://docs.claude.com/en/docs/claude-code) — my
local plugins.

```md tangle:~/.claude/CLAUDE.md
# Global Claude memory
```

## Marketplace

All my plugins are served from one marketplace, `joakimmj`, defined in
[`.claude-plugin/marketplace.json`](../.claude-plugin/marketplace.json) at the repo
root. It is hand-written (the repo root is outside `dist/`, so nothing tangles
there) and points at the tangled plugins under `dist/claude/plugins/`, which are
committed. Adding a plugin = new `claude_<name>.md` + an entry in that file.

| Plugin | Doc |
| --- | --- |
| `no-fluff` | [claude_no_fluff](claude_no_fluff.md) |
| `casefile` | [claude_casefile](claude_casefile.md) |
| `scribe` (handover, study-notes) | [claude_scribe](claude_scribe.md) |

Any machine (pulls from GitHub, so push first):

* `/plugin marketplace add joakimmj/dotfiles`
* `/plugin install <plugin>@joakimmj`

While developing, add the local checkout instead; `make claude` then
`/plugin marketplace update joakimmj` picks up changes without pushing:

* `/plugin marketplace add ~/dev/dotfiles`

Claude Code only installs an update when the plugin's `version` changes, so bump
it on every edit. Restart Claude Code after updating.

## Keybindings

Scroll with `j`/`k` in the pane (transcript) view. `alt+v` pastes an image in
chat (`ctrl+v` is usually taken by the terminal).

```json tangle:~/.claude/keybindings.json
{
  "$schema": "https://www.schemastore.org/claude-code-keybindings.json",
  "$docs": "https://code.claude.com/docs/en/keybindings",
  "bindings": [
    {
      "context": "Chat",
      "bindings": { "alt+v": "chat:imagePaste" }
    },
    {
      "context": "Pane",
      "bindings": { "j": "pane:scrollDown", "k": "pane:scrollUp" }
    }
  ]
}
```
