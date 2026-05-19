# Plan 01 — Cache-stable tool gating

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop `syncActiveTools()` from mutating `pi.setActiveTools()` whenever the orchestrator's mode changes. Move mode enforcement from tool-visibility (cache-hostile) to a `tool_call` PreToolUse guard (cache-neutral).

**Architecture:** Register all 17 orchestrator tools once at startup. Track current mode (`idle` | `goal_active`) as a state field, not as a visibility flip. A single `tool_call` event handler blocks GOAL_ACTIVE-only tools when mode is `idle`, returning a structured `{block, reason}` matching the existing `ratify_goal_completion` guard at `pi-orchestrator/index.ts:2817`.

**Tech Stack:** TypeScript, vitest, `@earendil-works/pi-coding-agent` ExtensionAPI.

---

## File map

| File | Action | Responsibility |
|---|---|---|
| `pi-orchestrator/mode-guard.ts` | Create | Exports `currentMode()`, `setMode(m)`, `isToolAllowedIn(toolName, mode)`. Pure module; no pi API calls. |
| `pi-orchestrator/mode-guard.test.ts` | Create | Vitest unit tests for the guard module. |
| `pi-orchestrator/tool-sets.ts` | Modify | Add `IDLE_ONLY` and `GOAL_ACTIVE_ONLY` exports; keep `ALL_ORCHESTRATOR_TOOLS` and `activeToolsFor` for backwards compat. |
| `pi-orchestrator/index.ts:373-383` | Modify | Replace body of `syncActiveTools()` so it ONLY updates the mode state field; remove all `pi.setActiveTools(...)` mutation. |
| `pi-orchestrator/index.ts:1785` (default export top) | Modify | Add a `tool_call` handler that blocks GOAL_ACTIVE-only tools when mode is `idle`. |
| `_lib/trace.ts` | Modify | Add `mode_denied` trace event type. |
| `_lib/trace.test.ts` | Modify | Add a test asserting `mode_denied` events are recorded and appear in `rollup()`. |
| `oracle-status-bar/index.ts` | Modify | Show current orchestrator mode (`idle` / `goal_active`) in the dashboard overlay. |
| `oracle-status-bar/footer-lifecycle.test.ts` | Modify | Add a regression test that the mode indicator updates on goal change. |

---

## Task 1.1: Create the mode-guard module

**Files:**
- Create: `pi-orchestrator/mode-guard.ts`
- Test: `pi-orchestrator/mode-guard.test.ts`

- [ ] **Step 1: Write the failing test**

Create `pi-orchestrator/mode-guard.test.ts`:

```typescript
import { describe, it, expect, beforeEach } from "vitest";
import {
  currentMode,
  setMode,
  isToolAllowedIn,
  IDLE_ONLY,
  GOAL_ACTIVE_ONLY,
} from "./mode-guard";

describe("mode-guard", () => {
  beforeEach(() => setMode("idle"));

  it("starts in idle", () => {
    expect(currentMode()).toBe("idle");
  });

  it("transitions to goal_active", () => {
    setMode("goal_active");
    expect(currentMode()).toBe("goal_active");
  });

  it("allows IDLE_ONLY tools in idle mode", () => {
    for (const t of IDLE_ONLY) {
      expect(isToolAllowedIn(t, "idle")).toBe(true);
    }
  });

  it("denies GOAL_ACTIVE_ONLY tools in idle mode", () => {
    for (const t of GOAL_ACTIVE_ONLY) {
      expect(isToolAllowedIn(t, "idle")).toBe(false);
    }
  });

  it("allows GOAL_ACTIVE_ONLY tools in goal_active mode", () => {
    for (const t of GOAL_ACTIVE_ONLY) {
      expect(isToolAllowedIn(t, "goal_active")).toBe(true);
    }
  });

  it("allows IDLE_ONLY tools in goal_active mode (idle tools always allowed)", () => {
    for (const t of IDLE_ONLY) {
      expect(isToolAllowedIn(t, "goal_active")).toBe(true);
    }
  });

  it("returns true for unknown tool names (not our concern)", () => {
    expect(isToolAllowedIn("Read", "idle")).toBe(true);
    expect(isToolAllowedIn("Bash", "goal_active")).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run pi-orchestrator/mode-guard.test.ts`
Expected: FAIL with `Cannot find module './mode-guard'`.

- [ ] **Step 3: Write minimal implementation**

Create `pi-orchestrator/mode-guard.ts`:

```typescript
export type OrchestratorMode = "idle" | "goal_active";

export const IDLE_ONLY: readonly string[] = Object.freeze([
  "get_goal",
  "TaskList",
  "TaskReadyList",
  "TaskGet",
  "create_goal_draft",
]);

export const GOAL_ACTIVE_ONLY: readonly string[] = Object.freeze([
  "TaskCreate",
  "TaskUpdate",
  "TaskClaim",
  "TaskRelease",
  "TaskEvidenceAdd",
  "ProcessTaskStart",
  "ProcessTaskStop",
  "ProcessTaskList",
  "ProcessTaskRead",
  "ProcessTaskCleanup",
  "TaskOutput",
  "TaskStop",
  "update_goal_draft",
  "ratify_goal_completion",
]);

const ALL_ORCH_TOOLS = new Set<string>([...IDLE_ONLY, ...GOAL_ACTIVE_ONLY]);
const GOAL_ONLY = new Set<string>(GOAL_ACTIVE_ONLY);

let mode: OrchestratorMode = "idle";

export function currentMode(): OrchestratorMode {
  return mode;
}

export function setMode(m: OrchestratorMode): void {
  mode = m;
}

export function isToolAllowedIn(toolName: string, m: OrchestratorMode): boolean {
  if (!ALL_ORCH_TOOLS.has(toolName)) return true; // foreign tool — not our concern
  if (m === "goal_active") return true;
  return !GOAL_ONLY.has(toolName);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run pi-orchestrator/mode-guard.test.ts`
Expected: PASS, 7 tests.

- [ ] **Step 5: Commit**

```bash
git add pi-orchestrator/mode-guard.ts pi-orchestrator/mode-guard.test.ts
git commit -m "feat(orchestrator): cache-stable mode-guard module"
```

---

## Task 1.2: Update tool-sets.ts to re-export the guard's sets

**Files:**
- Modify: `pi-orchestrator/tool-sets.ts`
- Modify: `pi-orchestrator/tool-sets.test.ts`

- [ ] **Step 1: Read the existing test**

Run: `cat pi-orchestrator/tool-sets.test.ts`

Note the existing assertions about `activeToolsFor("idle")` and `activeToolsFor("goal_active")`. The new module must remain backwards compatible with them.

- [ ] **Step 2: Modify tool-sets.ts to delegate to mode-guard**

Replace the body of `pi-orchestrator/tool-sets.ts` with:

```typescript
import { IDLE_ONLY, GOAL_ACTIVE_ONLY, type OrchestratorMode } from "./mode-guard";

export type { OrchestratorMode };

export const ALL_ORCHESTRATOR_TOOLS: readonly string[] = Object.freeze([
  ...IDLE_ONLY,
  ...GOAL_ACTIVE_ONLY,
]);

export function activeToolsFor(mode: OrchestratorMode): string[] {
  if (mode === "idle") return IDLE_ONLY.slice();
  return [...IDLE_ONLY, ...GOAL_ACTIVE_ONLY];
}
```

- [ ] **Step 3: Run existing tests to verify no regression**

Run: `pnpm vitest run pi-orchestrator/tool-sets.test.ts`
Expected: PASS (all prior assertions still hold).

- [ ] **Step 4: Commit**

```bash
git add pi-orchestrator/tool-sets.ts
git commit -m "refactor(orchestrator): tool-sets delegates to mode-guard module"
```

---

## Task 1.3: Replace `syncActiveTools` body — no more visibility mutation

**Files:**
- Modify: `pi-orchestrator/index.ts:373-383`

- [ ] **Step 1: Read the current function**

Open `pi-orchestrator/index.ts` and locate `function syncActiveTools(pi: ExtensionAPI): void` at line 373.

Current body:
```typescript
function syncActiveTools(pi: ExtensionAPI): void {
  const status = state.goal?.status;
  const mode: OrchestratorMode =
    !state.goal || status === "complete" || status === "abandoned"
      ? "idle"
      : "goal_active";
  const current = pi.getActiveTools();
  const nonOurs = current.filter((n) => !ALL_ORCHESTRATOR_TOOLS.includes(n));
  const ours = activeToolsFor(mode);
  pi.setActiveTools([...nonOurs, ...ours]);
}
```

- [ ] **Step 2: Replace the function body**

Edit `pi-orchestrator/index.ts:373-383` to:

```typescript
function syncActiveTools(_pi: ExtensionAPI): void {
  // Cache-stable mode tracking. All orchestrator tools stay registered;
  // the tool_call PreToolUse guard below blocks GOAL_ACTIVE_ONLY tools
  // when state.goal is absent/complete/abandoned. Mutating setActiveTools
  // here would fragment the prompt cache on every goal mode change.
  const status = state.goal?.status;
  const mode: import("./mode-guard").OrchestratorMode =
    !state.goal || status === "complete" || status === "abandoned"
      ? "idle"
      : "goal_active";
  import("./mode-guard").then((m) => m.setMode(mode));
}
```

Wait — top-level dynamic import in a sync function is wrong. Use a static import at the top instead.

Add to imports near `pi-orchestrator/index.ts:30`:

```typescript
import { setMode as setOrchestratorMode } from "./mode-guard";
```

Then the function body becomes:

```typescript
function syncActiveTools(_pi: ExtensionAPI): void {
  const status = state.goal?.status;
  const mode =
    !state.goal || status === "complete" || status === "abandoned"
      ? "idle"
      : "goal_active";
  setOrchestratorMode(mode);
}
```

The `_pi` parameter is kept (prefixed `_`) so callers do not need to change.

- [ ] **Step 3: Run the full orchestrator test suite**

Run: `pnpm vitest run pi-orchestrator/`
Expected: PASS for `tool-sets.test.ts` and `mode-guard.test.ts`. Any other suites already passing should still pass.

- [ ] **Step 4: Commit**

```bash
git add pi-orchestrator/index.ts
git commit -m "refactor(orchestrator): syncActiveTools no longer mutates pi.setActiveTools"
```

---

## Task 1.4: Add the `tool_call` PreToolUse guard

**Files:**
- Modify: `pi-orchestrator/index.ts` — add a second `pi.on("tool_call", ...)` handler in the default export.

- [ ] **Step 1: Write the failing test**

Append to `pi-orchestrator/mode-guard.test.ts`:

```typescript
import { evaluateToolCall } from "./mode-guard";

describe("evaluateToolCall", () => {
  beforeEach(() => setMode("idle"));

  it("allows TaskList in idle", () => {
    expect(evaluateToolCall("TaskList")).toBeUndefined();
  });

  it("blocks TaskCreate in idle with a structured reason", () => {
    const r = evaluateToolCall("TaskCreate");
    expect(r).toEqual({
      block: true,
      reason: expect.stringContaining("requires an active /goal"),
    });
  });

  it("allows TaskCreate in goal_active", () => {
    setMode("goal_active");
    expect(evaluateToolCall("TaskCreate")).toBeUndefined();
  });

  it("ignores foreign tools", () => {
    expect(evaluateToolCall("Bash")).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run pi-orchestrator/mode-guard.test.ts`
Expected: FAIL with `evaluateToolCall is not a function`.

- [ ] **Step 3: Implement `evaluateToolCall` in mode-guard.ts**

Append to `pi-orchestrator/mode-guard.ts`:

```typescript
export interface ToolCallBlock {
  block: true;
  reason: string;
}

export function evaluateToolCall(toolName: string): ToolCallBlock | undefined {
  if (isToolAllowedIn(toolName, currentMode())) return undefined;
  return {
    block: true,
    reason:
      `Tool ${toolName} requires an active /goal. Current mode: ${currentMode()}. ` +
      "Propose a goal via create_goal_draft and confirm with /goal accept <token>.",
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run pi-orchestrator/mode-guard.test.ts`
Expected: PASS, 11 tests total.

- [ ] **Step 5: Wire the guard into the orchestrator's `tool_call` handler**

In `pi-orchestrator/index.ts`, locate the existing `pi.on("tool_call", ...)` handler at line 2817. Immediately above it, insert a second handler:

```typescript
  // ---------------------------------------------------------------------------
  // Cache-stable mode gate: block GOAL_ACTIVE_ONLY tools when mode is idle.
  // Replaces the legacy pi.setActiveTools() visibility flip in syncActiveTools.
  // ---------------------------------------------------------------------------
  pi.on("tool_call", (event) => {
    const decision = evaluateToolCall(event.toolName);
    if (decision) return decision;
  });
```

Add `evaluateToolCall` to the import line at the top:

```typescript
import {
  setMode as setOrchestratorMode,
  evaluateToolCall,
} from "./mode-guard";
```

- [ ] **Step 6: Run full vitest suite**

Run: `pnpm test`
Expected: All existing tests pass; no regression.

- [ ] **Step 7: Commit**

```bash
git add pi-orchestrator/index.ts pi-orchestrator/mode-guard.ts pi-orchestrator/mode-guard.test.ts
git commit -m "feat(orchestrator): block GOAL_ACTIVE_ONLY tools via tool_call guard"
```

---

## Task 1.5: Add `mode_denied` Trace event

**Files:**
- Modify: `_lib/trace.ts`
- Modify: `_lib/trace.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `_lib/trace.test.ts`:

```typescript
it("records mode_denied events and surfaces them in rollup", () => {
  const trace = new Trace();
  trace.record({
    type: "mode_denied",
    ts: Date.now(),
    toolName: "TaskCreate",
    mode: "idle",
  });
  const events = trace.snapshot();
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    type: "mode_denied",
    toolName: "TaskCreate",
    mode: "idle",
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run _lib/trace.test.ts`
Expected: FAIL with a typecheck error on the unknown `mode_denied` discriminant.

- [ ] **Step 3: Extend the TraceEvent union**

In `_lib/trace.ts`, extend the `TraceEvent` union to include:

```typescript
  | { type: "mode_denied"; ts: number; toolName: string; mode: "idle" | "goal_active" }
```

- [ ] **Step 4: Update rollup to count denials**

Extend `TraceRollup` interface in `_lib/trace.ts`:

```typescript
export interface TraceRollup {
  // ... existing fields ...
  modeDeniedCount: number;
}
```

Extend the `rollup()` implementation to count `mode_denied` events:

```typescript
    let modeDeniedCount = 0;
    for (const e of this.buf) {
      // ... existing cases ...
      else if (e.type === "mode_denied") {
        modeDeniedCount++;
      }
    }
    return {
      // ... existing fields ...
      modeDeniedCount,
    };
```

- [ ] **Step 5: Run test to verify it passes**

Run: `pnpm vitest run _lib/trace.test.ts`
Expected: PASS.

- [ ] **Step 6: Emit the event from the orchestrator guard**

In `pi-orchestrator/index.ts`, modify the new `tool_call` guard added in Task 1.4 to record the trace event when blocking:

```typescript
import { getSharedTrace } from "../_lib";
// ...

  pi.on("tool_call", (event) => {
    const decision = evaluateToolCall(event.toolName);
    if (decision) {
      getSharedTrace(pi).record({
        type: "mode_denied",
        ts: Date.now(),
        toolName: event.toolName,
        mode: currentMode(),
      });
      return decision;
    }
  });
```

Make sure `currentMode` is in the import:

```typescript
import {
  setMode as setOrchestratorMode,
  evaluateToolCall,
  currentMode,
} from "./mode-guard";
```

- [ ] **Step 7: Commit**

```bash
git add _lib/trace.ts _lib/trace.test.ts pi-orchestrator/index.ts
git commit -m "feat(trace): mode_denied event + orchestrator emits it on guard block"
```

---

## Task 1.6: Surface mode in oracle-status-bar dashboard

**Files:**
- Modify: `oracle-status-bar/index.ts`
- Modify: `oracle-status-bar/footer-lifecycle.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `oracle-status-bar/footer-lifecycle.test.ts`:

```typescript
it("renders the current orchestrator mode in the dashboard line", async () => {
  const trace = new Trace();
  const line = renderDashboardLine({
    mode: "goal_active",
    trace: trace.rollup(),
    width: 120,
  });
  expect(line).toMatch(/mode:\s*goal_active/);
});
```

Add the import at the top of the test file:

```typescript
import { renderDashboardLine } from "./index";
import { Trace } from "../_lib/trace";
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run oracle-status-bar/`
Expected: FAIL with `renderDashboardLine is not exported`.

- [ ] **Step 3: Add `renderDashboardLine` export to oracle-status-bar/index.ts**

Near the top of `oracle-status-bar/index.ts` (after imports), export:

```typescript
import type { TraceRollup } from "../_lib/trace";

export interface DashboardLineInput {
  mode: "idle" | "goal_active" | string;
  trace: TraceRollup;
  width: number;
}

export function renderDashboardLine(input: DashboardLineInput): string {
  const pct = (input.trace.cacheHitRate * 100).toFixed(0);
  const cost = input.trace.totalCostUsd.toFixed(4);
  const line = `mode: ${input.mode} | cache-hit: ${pct}% | cost: $${cost} | denied: ${input.trace.modeDeniedCount}`;
  return line.length > input.width ? line.slice(0, input.width) : line;
}
```

- [ ] **Step 4: Wire it into the actual dashboard renderer**

Locate the existing `/oracle dashboard` rendering code in `oracle-status-bar/index.ts`. Replace the existing single-line summary with a call to `renderDashboardLine({mode: currentOrchestratorMode(), trace: getSharedTrace(pi).rollup(), width: termWidth})`.

To read the orchestrator mode without coupling the two extensions, add a small accessor in `_lib/`. Create `_lib/orch-mode-bridge.ts`:

```typescript
const SHARED = Symbol.for("pi-extensions.orch-mode");
type Host = { [SHARED]?: () => string };

export function publishOrchestratorMode(host: object, read: () => string): void {
  (host as Host)[SHARED] = read;
}

export function readOrchestratorMode(host: object): string {
  return (host as Host)[SHARED]?.() ?? "unknown";
}
```

Export it from `_lib/index.ts`:

```typescript
export * from "./orch-mode-bridge";
```

In `pi-orchestrator/index.ts` default export, after the existing `pi.on("session_start", ...)` registration, call:

```typescript
import { publishOrchestratorMode } from "../_lib";
// ...
publishOrchestratorMode(pi, () => currentMode());
```

In `oracle-status-bar/index.ts` default export, before the `pi.registerCommand("oracle", ...)`, call:

```typescript
import { readOrchestratorMode } from "../_lib";
// usage at render time:
const mode = readOrchestratorMode(pi);
```

- [ ] **Step 5: Run tests**

Run: `pnpm test`
Expected: PASS, including new test.

- [ ] **Step 6: Manual smoke test**

Run pi in this repo, type `/oracle dashboard`. Expected: the dashboard line includes `mode: idle | cache-hit: ...% | cost: $... | denied: ...`.

If pi is not available locally, skip this step and rely on the unit test.

- [ ] **Step 7: Commit**

```bash
git add _lib/index.ts _lib/orch-mode-bridge.ts oracle-status-bar/index.ts oracle-status-bar/footer-lifecycle.test.ts pi-orchestrator/index.ts
git commit -m "feat(oracle): dashboard surfaces orchestrator mode + denied count"
```

---

## Done condition

- [ ] `pnpm test` passes with the new mode-guard, trace, and dashboard tests.
- [ ] `pi.setActiveTools()` is no longer called anywhere in `pi-orchestrator/index.ts` (verify with `grep -n "setActiveTools" pi-orchestrator/`; the only hit should be in this plan document).
- [ ] `Trace.rollup().modeDeniedCount` reflects the number of blocked GOAL_ACTIVE-only calls in idle.
- [ ] `/oracle dashboard` shows `mode: idle` or `mode: goal_active` correctly.
- [ ] Manual: start two pi sessions back-to-back without setting a goal, send the same user prompt in each. The second turn's `usage.cacheRead` (visible via Oracle status bar) should be substantially non-zero — proving the tool prefix is now stable.

## Rollback

If a hidden caller depends on `setActiveTools` being mutated (unlikely given the codebase scan), revert by:

```bash
git revert <commits from this plan>
```

The mode-guard module can stay; reverting `syncActiveTools` to its original body restores the old behaviour.

## Notes

- This plan deliberately does NOT remove `ALL_ORCHESTRATOR_TOOLS` or `activeToolsFor` to keep external callers (if any in pi base) working.
- The `tool_call` guard uses the same `{block: true, reason: string}` shape verified at `pi-orchestrator/index.ts:2817-2829`. If pi's published typings name it differently, adjust the return shape but keep the semantic.
