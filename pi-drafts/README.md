# pi-drafts

Generalises the draft/ratify pattern already used for `/goal`. Every
write-class tool may propose a draft instead of executing; the user runs
`/accept <token>` to ratify; the agent then re-calls the same tool with
`accepted_token: <token>` to actually execute.

## Commands

| Command | Effect |
|---|---|
| `/accept <token>` | Mark the draft as ratified. The agent should re-call the original tool with `accepted_token`. |
| `/draft list` | List pending drafts. |
| `/draft show <token>` | Show a draft's payload. |
| `/draft reject <token>` | Discard a draft. |

## Drafted tools

| Tool | Why drafted |
|---|---|
| `create_goal_draft` → `ratify_goal_completion` | Goal lifecycle (existing pre-Plan 05 behaviour, unchanged) |
| `ProcessTaskStart` | Shell exec is irreversible at the OS layer |

To add a new tool, call `readDraftRegistry(pi)` in the tool's `execute()`,
propose a draft when no `accepted_token` is supplied, and re-validate on
the ratified call.

## Why TTL = 1 hour

The shared registry uses a 60-minute TTL. This is long enough for the user
to step away and come back, short enough that stale drafts never silently
execute. Tune via `createDraftRegistry({ttlMs})` if needed.

## Limitations

- `/accept` does not auto-execute — the agent must re-call the tool with
  `accepted_token`. This is intentional defence-in-depth: the registry's
  ratified payload is the one that runs, not whatever the agent claims
  to remember from the proposal.
- The registry is in-memory only. A session shutdown discards pending
  drafts. This is also intentional — pending drafts should not survive
  a restart unattended.
