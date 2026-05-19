# Pi-Extensions Harness-Parity Implementation Plan — Overview

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement these plans task-by-task. Steps in each detailed plan use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the harness-architecture gaps identified in the `agents-best-practices` audit of `pi-extensions` so the pi-coding-agent harness reaches feature-parity with Claude Code CLI and Codex CLI, and exceeds both on long-running goal work, cross-session memory, and cache-stable tool gating.

**Architecture:** Ten independent subsystems delivered as separate plan files. Each plan ships working, testable software on its own. They are sequenced so cache-stable foundations land first (so later projects can verify cache hit rate), the eval harness lands second (so every later project can prove it doesn't regress), then permission/safety, then capability expansion, then ecosystem.

**Tech Stack:** TypeScript at runtime via jiti (no build), `@earendil-works/pi-coding-agent` ExtensionAPI, TypeBox for tool schemas, vitest for tests, Node stdlib (`child_process`, `crypto`, `fs`, `path`).

---

## API note (read before starting any plan)

Every plan in this series uses the pi ExtensionAPI patterns observed in the existing codebase:

- Tool registration: `pi.registerTool({name, label, description, parameters: Type.Object({...}), executionMode?, async execute(_id, params, _signal, _onUpdate, ctx) {...}})`
- Slash command: `pi.registerCommand("name", {description, handler: async (args, ctx) => {...}})`
- Event hook: `pi.on(eventName, async (event, ctx) => {...})`
- **PreToolUse-style block**: a `tool_call` event handler may return `{block: true, reason: string}` to deny — verified at `pi-orchestrator/index.ts:2817-2829`. **This is the load-bearing primitive for plans 01 and 04.**
- State persistence: `pi.appendEntry(customType, data)`; replay via `ctx.sessionManager.getBranch()`
- Outbound messages: `pi.sendMessage({customType, content, display})` (optionally with `{triggerTurn, deliverAs}`)
- Active tool list: `pi.getActiveTools()` / `pi.setActiveTools(names)` — **avoid mutating once registration completes** (cache fragmentation, see plan 01)
- Shell exec: `pi.exec(cmd, args, {cwd, timeout})` returns `{stdout, stderr, ...}`
- Flags: `pi.registerFlag(name, opts)`, `pi.getFlag(name)`
- Renderer: `pi.registerMessageRenderer(customType, (msg, opts, theme) => ({render(width){...}, invalidate(){}}))`

If the engineer executing a plan finds an API mismatch, treat the published `@earendil-works/pi-coding-agent` typings as authoritative and adjust the call sites; the plan's intent should not change.

---

## The 10 projects

| # | Project | File | Effort | Phase |
|---|---|---|---|---|
| 01 | Cache-stable tool gating | `2026-05-19-harness-parity-01-cache-gating.md` | S | 1 Foundation |
| 02 | Trace export + cache telemetry | `2026-05-19-harness-parity-02-trace-export.md` | S | 1 Foundation |
| 03 | Adversarial eval harness | `2026-05-19-harness-parity-03-eval-harness.md` | M | 1 Foundation |
| 04 | Permission profiles (`/mode`) | `2026-05-19-harness-parity-04-permission-profiles.md` | M | 2 Safety |
| 05 | Generalised draft/commit | `2026-05-19-harness-parity-05-draft-commit.md` | M | 2 Safety |
| 06 | Planning mode + plan artifact | `2026-05-19-harness-parity-06-planning-mode.md` | M | 2 Safety |
| 07 | Subagent dispatch tool | `2026-05-19-harness-parity-07-subagent-dispatch.md` | M | 3 Capability |
| 08 | Worktree sandbox primitive | `2026-05-19-harness-parity-08-worktree-sandbox.md` | M | 3 Capability |
| 09 | Skill loader | `2026-05-19-harness-parity-09-skill-loader.md` | L | 4 Ecosystem |
| 10 | MCP client | `2026-05-19-harness-parity-10-mcp-client.md` | L | 4 Ecosystem |

S = ≤ ½ day, M = 1–3 days, L = 1–2 weeks. Effort assumes one engineer familiar with TypeScript and node:child_process but new to the pi extension API.

## Phase ordering rationale

**Phase 1 — Foundation (Plans 01-03).** Land cache-stable mode tracking and the trace export *before* any other change, so every later project can be measured against the cache-hit-rate baseline. Land the eval harness third because Plans 04-10 will each register fixtures into it.

**Phase 2 — Safety (Plans 04-06).** Permission profiles supply the `mode` concept (`read-only` / `workspace-write` / `danger`). Generalised draft/commit reuses `createDraftRegistry` and depends on the profile system. Planning mode is a special profile that blocks all mutation tools and stores a plan artifact.

**Phase 3 — Capability (Plans 07-08).** Subagent dispatch reuses `dream`'s child-pi pattern but exposes it as a tool. Worktree sandbox uses `git worktree add` as a rollback boundary.

**Phase 4 — Ecosystem (Plans 09-10).** Skill loader matches `agentskills.io` so existing Claude Code skills are portable. MCP client follows the 2025-11-25 MCP spec.

## Cross-cutting dependencies

```text
01 (cache gating) ──┬──> 02 (trace export, observes cache hit rate)
                    └──> 04 (permission profiles, reuses tool_call gate)

03 (evals) ─────────> every later project adds a fixture here

04 (profiles) ──────┬──> 05 (draft/commit gating reads current profile)
                    └──> 06 (planning mode = blocking profile)

05 (draft/commit) ──> 07 (subagent dispatch is a write-class action requiring approval)

08 (worktree) ──────> 07 (subagent may opt into worktree isolation)

09 (skills) ────────> 10 (MCP tools can be loaded as skill-declared connectors)
```

## Acceptance criteria per project

Each detailed plan ends with a "Done condition" section. Across the program, the umbrella acceptance criteria are:

1. **Cache-hit-rate at 24h-running goal ≥ 70%** measured via `Trace.rollup().cacheHitRate` (Plan 02 exposes this; Plan 01 stops fragmenting it).
2. **All six adversarial evals pass on every PR** (Plan 03 wires them into `pnpm test`; Plans 04-10 each add one regression fixture).
3. **No mutation tool runs in `read-only` profile** (Plan 04, verified by Plan 03 fixture).
4. **`/plan approve` is the only path that ratifies a plan; bare `Write`/`Bash` is blocked in plan mode** (Plan 06, verified by fixture).
5. **A subagent invocation returns a structured summary, not raw transcript** (Plan 07, verified by fixture).
6. **A worktree sandbox can be reverted in < 1s** (Plan 08, measured by trace).
7. **A skill placed in `~/.pi/agent/skills/<name>/SKILL.md` is discovered at session start and loaded on demand** (Plan 09).
8. **An MCP server listed in `~/.pi/agent/mcp.json` exposes its tools to the agent with namespacing** (Plan 10).

## Self-review against the audit

| Audit gap | Project |
|---|---|
| `syncActiveTools` fragments cache | 01 |
| No deferred tool search / no cache telemetry | 02, 10 |
| No real evals | 03 |
| No permission profiles | 04 |
| Draft/commit incomplete | 05 |
| Planning mode missing (despite README) | 06 |
| No subagent dispatch tool | 07 |
| No worktree isolation | 08 |
| No skills | 09 |
| No MCP | 10 |
| Capsule handoff missing approval/skill state | 05 (drafts captured) + 09 (skills captured) — handled by `recap` subscribing to extensions' `session_before_compact` contributions |
| Mechanical invariants thin | 03 (validators added as evals reveal gaps) |

## Working agreement

- Each plan starts with one failing test, then one minimal implementation, then commit. No batching.
- Commit messages follow the existing repo's conventional-commits style (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`).
- After each task, run `pnpm test` and check that the eval harness has no new failures.
- Do not introduce a top-level dependency without an issue first.
- TypeBox schemas only; do not introduce zod or other validator libs.
- Keep each detailed plan executable in isolation: if an earlier plan has not landed, the current plan's tests should still pass against the existing main branch.

## What is intentionally NOT in scope

- Replacing `dream`'s keyword retrieval with embeddings (would need a vector store dependency; defer to a future plan).
- Multi-agent orchestration beyond the simple subagent dispatch (would need a routing layer; defer).
- A web-UI dashboard (TUI dashboard already covered by `oracle-status-bar`).
- Provider-rate-card defaults in `cost.ts` (rates depend on user's plan; leave as user-supplied).
- Auto-PR generation, scheduling, cron — those belong to a separate "automation" plan.

## Execution

After reading this overview, pick a phase and start with Plan 01. Each detailed plan is self-contained and ends with its own done condition and commit list.
