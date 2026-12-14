---
created: 2026-12-14
tool: claude
tags: [ai, plugin, scribe]
---
<!-- SYNAPSES -->
- **up:** [claude_config](claude_config.md)
- **down:** [claude_scribe_handover](claude_scribe_handover.md), [claude_scribe_study_notes](claude_scribe_study_notes.md)
***
<!-- /SYNAPSES -->

# Claude plugin: scribe

Note-taking skills: write the current conversation down, either as a handover
for a fresh session or as study notes. Bundled as one plugin so they install from
the `joakimmj` marketplace on any machine (see [claude_config](claude_config.md)). Plugin skills
are namespaced by the plugin name:

* `/scribe:handover` — [handover](claude_scribe_handover.md)
* `/scribe:study-notes` — [study-notes](claude_scribe_study_notes.md)

Each skill's `SKILL.md` is tangled from its own file into
`~/.claude/plugins/scribe/skills/<name>/`.

## Install

* `/plugin install scribe@joakimmj`

## Plugin manifest

Bump `version` on every change to any bundled skill, then
`/plugin marketplace update joakimmj` and `/plugin update scribe@joakimmj`.

```json tangle:~/.claude/plugins/scribe/.claude-plugin/plugin.json
{
  "name": "scribe",
  "version": "1.0.0",
  "description": "Note-taking skills: handover (session snapshot) and study-notes (Zettelkasten notes).",
  "author": {
    "name": "zero_ir",
    "email": "joakim@myrvoll.dev"
  }
}
```
