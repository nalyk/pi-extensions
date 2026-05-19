# pi-plans

Planning mode for pi-coding-agent. Adds a fourth permission profile
(`planning`), a plan artifact store under `~/.pi/agent/plans/`, and two
tools the agent can call while in planning profile.

## Workflow

1. User: `/mode planning`
2. Agent: `propose_plan_draft({title, objective, body})` → returns token
3. User reviews the proposed text in the UI
4. User: `/plan approve <token>` → plan written to `~/.pi/agent/plans/active/<id>.md`
5. User: `/mode workspace-write` to begin executing

## Tools

| Tool | Visible in profile | Purpose |
|---|---|---|
| `propose_plan_draft` | all | Propose a plan; returns draft token |
| `read_active_plan` | all | List or read active plans |

## Commands

| Command | Effect |
|---|---|
| `/plan list` | List active plan ids |
| `/plan current` | Same as list (alias) |
| `/plan approve <token>` | Ratify a proposed plan; writes the artifact |
| `/plan archive <id>` | Move a plan to `~/.pi/agent/plans/archived/` |

## Why a separate profile

Planning mode is a hard boundary. While active, the harness blocks every
write tool. This prevents an over-eager agent from starting to implement
before the user has approved the plan. It also makes the plan artifact
the durable source of truth — not a chat message that the next compaction
might lose.

## Plan artifact location

Default: `~/.pi/agent/plans/active/`. Override with `PI_PLAN_ROOT` env var
(read once at extension load).

## Limitations

- Plan body is free-form Markdown. The harness does not enforce a schema
  on the body; a strict validator could check for required sections.
- Plans are not auto-archived on completion. The user must run `/plan archive`.
