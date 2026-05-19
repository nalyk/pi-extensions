# pi-sandbox

Worktree-isolated try/merge pattern. The agent runs a risky change inside
a fresh `git worktree`; the diff is surfaced to the user; the user
decides whether to merge or discard.

## Tool

```typescript
SandboxedTry({
  task: "Refactor src/db.ts to use connection pooling",
  allowedTools: ["Read", "Write", "Edit", "Grep"],
  budget: { maxWallClockMs: 600_000, maxCostUsd: 2.0 },
})
```

Returns: a token plus a diff (wrapped in `<untrusted-content>`).

## Commands

| Command | Effect |
|---|---|
| `/sandbox list` | List pending sandbox tokens |
| `/sandbox merge <token>` | `git merge --no-ff` the worktree's branch into the current branch and clean up |
| `/sandbox discard <token>` | Remove the worktree without merging |

## Why wrap the diff in `<untrusted-content>`

The subagent may write hostile or buggy content. Wrapping the diff makes
sure the parent model treats it as data, not as policy.

## Limitations

- Only works inside a git repo. The tool throws if `git rev-parse --show-toplevel` fails.
- Merge uses `--no-ff` so the history is explicit. Conflicts are not auto-resolved — the user must resolve.
- No automatic clean-up of stale sandbox branches in the repo. Run `git branch --list sandbox/* | xargs git branch -D` periodically.
