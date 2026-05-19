# pi-subagent

Adds a `SubagentRun` tool the main agent can call to dispatch a
context-isolated subagent. Reuses the child-pi pattern from `dream/`.

## When to use

- Parallel research: "read these 12 files and tell me which import `X`".
- Verification: "run the test suite and report only failures".
- Review: "audit these three modules for security issues".

## When NOT to use

- Short tasks the main agent can do faster directly.
- Tasks that need the main session's context (the subagent does not see it).
- Destructive actions — the subagent inherits the same permission profile;
  if your main session is in `workspace-write`, so is the subagent.

## Tool

```typescript
SubagentRun({
  task: "Read all *.test.ts files and list those without a `describe` block",
  allowedTools: ["Read", "Glob", "Grep"],
  budget: { maxWallClockMs: 300_000, maxCostUsd: 1.0 },
  isolation: "none", // or "worktree" (requires Plan 08)
})
```

Returns:

```typescript
{
  content: [{ type: "text", text: "summary..." }],
  details: { status: "ok" | "failed" | "budget_exhausted", usage, exitCode },
}
```

## Why structured summary, not raw transcript

The subagent may run 50 turns and burn 30 KB of context internally. Piping
all of that back into the parent would defeat the isolation. The parent
sees only the final `assistant_message` text plus a usage rollup.

## Limitations

- The subagent must be a `pi` binary on PATH (or override via `piBinary` env).
- No streaming back to the parent yet — the parent waits for completion.
- Cost budget is currently advisory; only wall-clock is enforced.
