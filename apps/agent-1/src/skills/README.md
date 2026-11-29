# Skills

Flue auto-discovers `SKILL.md` files under `src/skills/<slug>/SKILL.md`. Each
SKILL.md needs YAML frontmatter with at least `name` (matching the directory)
and `description`.

This template ships with no skills by default — the basic tool palette from
`@ice-nine/agent-tools` already covers file ops, todo tracking, and web
access via tool schemas. Add domain-specific skills here when you have a real
procedural concern to encode (e.g. "how to triage a support ticket").
