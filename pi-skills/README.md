# pi-skills

Discovers Agent Skills (per `agentskills.io/specification`) installed
under `~/.pi/agent/skills/` and exposes them via progressive disclosure.

## Layout

```
~/.pi/agent/skills/
  my-skill/
    SKILL.md            ← required, with YAML frontmatter
    references/         ← optional supporting files
      detail.md
```

`SKILL.md` frontmatter must include `name` and `description`. Example:

```markdown
---
name: my-skill
description: Use when the user asks to lint a Python file.
---

# my-skill

## When to use
...
```

## Behaviour

- At `session_start`, the extension walks the skills directory and injects
  a non-displayed `skill-map` message listing each skill's
  `name: description`. Total cost: ~1 line per skill.
- The agent calls `Skill({name: "my-skill"})` to load the full body of
  one skill. The body is returned as the tool result.

## Tool

```typescript
Skill({ name: "my-skill" })
```

## Commands

| Command | Effect |
|---|---|
| `/skills` | Print the current skill map |

## Why progressive disclosure

Loading every SKILL.md body at session start would inflate every prompt
by megabytes for a user with many skills. The session-start map gives the
agent enough information to *decide* whether to load a skill, without
paying the body-tokens cost.

## Compatibility with Claude Code skills

Skills with frontmatter matching the `agentskills.io` spec are portable
between Claude Code and pi. Body content is plain Markdown; no Claude-Code-
specific syntax is required.

## Limitations

- No script execution support yet. SKILL.md is plain Markdown.
- References (sub-files under `references/`) are not auto-loaded; the
  skill body must instruct the agent to `Read` them on demand.
- `model` frontmatter is parsed but not yet acted on (pi base may use it
  in a future version).
