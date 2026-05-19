# Plan 02 — Trace export + cache telemetry

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the shared `Trace` channel exportable as JSONL, surface cache-hit-rate and tools-hash in the export, and add a `/oracle export-trace [path]` slash command so users can prove cache stability after Plan 01 lands.

**Architecture:** Add `toJsonl()` and `summary()` methods to `Trace`. Compute a `tools_hash` from the registered tool names at session start and tag it on `turn_end` events. Add a slash command that writes the JSONL file using `fs/promises`.

**Tech Stack:** TypeScript, vitest, Node `fs/promises`, `crypto` for hashing.

---

## File map

| File | Action | Responsibility |
|---|---|---|
| `_lib/trace.ts` | Modify | Add `toJsonl()`, extend `turn_end` event with optional `toolsHash`, add `summary()`. |
| `_lib/trace.test.ts` | Modify | Test `toJsonl()` round-trip, `summary()` shape. |
| `_lib/trace-bridge.ts` | Modify | Capture registered tool names at session start, compute hash, attach to `turn_end` events. |
| `oracle-status-bar/index.ts` | Modify | Add `export-trace` subcommand. |
| `oracle-status-bar/trace-export.test.ts` | Create | Test the file-writing path with a tmp dir. |

---

## Task 2.1: Add `toJsonl()` to Trace

**Files:**
- Modify: `_lib/trace.ts`
- Modify: `_lib/trace.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `_lib/trace.test.ts`:

```typescript
it("toJsonl emits one JSON object per line, newline-terminated", () => {
  const trace = new Trace();
  trace.record({ type: "turn_start", ts: 1000, turnIndex: 0 });
  trace.record({
    type: "turn_end",
    ts: 2000,
    turnIndex: 0,
    durationMs: 1000,
    usage: {
      input: 100, output: 50, cacheRead: 200, cacheWrite: 0,
      totalTokens: 350,
      cost: { input: 0.001, output: 0.0005, cacheRead: 0.0002, cacheWrite: 0, total: 0.0017 },
    },
  });
  const jsonl = trace.toJsonl();
  const lines = jsonl.trim().split("\n");
  expect(lines).toHaveLength(2);
  expect(JSON.parse(lines[0])).toMatchObject({ type: "turn_start", turnIndex: 0 });
  expect(JSON.parse(lines[1])).toMatchObject({ type: "turn_end", turnIndex: 0 });
  expect(jsonl.endsWith("\n")).toBe(true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run _lib/trace.test.ts`
Expected: FAIL with `trace.toJsonl is not a function`.

- [ ] **Step 3: Implement `toJsonl()`**

In `_lib/trace.ts`, add a method to the `Trace` class:

```typescript
  toJsonl(): string {
    return this.buf.map((e) => JSON.stringify(e)).join("\n") + (this.buf.length ? "\n" : "");
  }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run _lib/trace.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add _lib/trace.ts _lib/trace.test.ts
git commit -m "feat(trace): toJsonl() emits one JSON event per line"
```

---

## Task 2.2: Add a high-level `summary()` for status bars

**Files:**
- Modify: `_lib/trace.ts`
- Modify: `_lib/trace.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `_lib/trace.test.ts`:

```typescript
it("summary returns a human-readable line under 200 chars", () => {
  const trace = new Trace();
  trace.record({
    type: "turn_end",
    ts: 1000,
    turnIndex: 0,
    durationMs: 500,
    usage: {
      input: 1000, output: 200, cacheRead: 3000, cacheWrite: 0,
      totalTokens: 4200,
      cost: { input: 0.01, output: 0.005, cacheRead: 0.003, cacheWrite: 0, total: 0.018 },
    },
  });
  const s = trace.summary();
  expect(s).toMatch(/turns=1/);
  expect(s).toMatch(/cache-hit=75%/); // 3000 / (1000+3000)
  expect(s).toMatch(/cost=\$0\.018/);
  expect(s.length).toBeLessThan(200);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run _lib/trace.test.ts`
Expected: FAIL with `trace.summary is not a function`.

- [ ] **Step 3: Implement `summary()`**

In `_lib/trace.ts`, add:

```typescript
  summary(): string {
    const r = this.rollup();
    return [
      `turns=${r.turnCount}`,
      `tools=${r.toolCallCount}`,
      `errors=${r.toolErrorCount}`,
      `cache-hit=${(r.cacheHitRate * 100).toFixed(0)}%`,
      `in=${r.totalInput}`,
      `out=${r.totalOutput}`,
      `cost=$${r.totalCostUsd.toFixed(4)}`,
    ].join(" ");
  }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run _lib/trace.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add _lib/trace.ts _lib/trace.test.ts
git commit -m "feat(trace): summary() one-line rollup"
```

---

## Task 2.3: Add `toolsHash` to turn_end events

**Files:**
- Modify: `_lib/trace.ts`
- Modify: `_lib/trace-bridge.ts`
- Modify: `_lib/trace.test.ts`

- [ ] **Step 1: Extend the event type**

In `_lib/trace.ts`, modify the `turn_end` variant of `TraceEvent`:

```typescript
  | {
      type: "turn_end";
      ts: number;
      turnIndex: number;
      durationMs: number;
      usage: Usage;
      toolsHash?: string;
    }
```

- [ ] **Step 2: Write the failing test**

Append to `_lib/trace.test.ts`:

```typescript
it("turn_end events accept an optional toolsHash", () => {
  const trace = new Trace();
  trace.record({
    type: "turn_end",
    ts: 1000,
    turnIndex: 0,
    durationMs: 100,
    toolsHash: "sha1:deadbeef",
    usage: {
      input: 10, output: 5, cacheRead: 0, cacheWrite: 0,
      totalTokens: 15,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  });
  const evt = trace.snapshot()[0] as Extract<ReturnType<Trace["snapshot"]>[number], { type: "turn_end" }>;
  expect(evt.toolsHash).toBe("sha1:deadbeef");
});
```

Wait — the `Extract<...>` form there is awkward when `snapshot()` returns a readonly array. Simplify:

```typescript
it("turn_end events accept an optional toolsHash", () => {
  const trace = new Trace();
  trace.record({
    type: "turn_end",
    ts: 1000,
    turnIndex: 0,
    durationMs: 100,
    toolsHash: "sha1:deadbeef",
    usage: {
      input: 10, output: 5, cacheRead: 0, cacheWrite: 0,
      totalTokens: 15,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  });
  const evt = trace.snapshot()[0];
  expect(evt.type).toBe("turn_end");
  if (evt.type === "turn_end") {
    expect(evt.toolsHash).toBe("sha1:deadbeef");
  }
});
```

- [ ] **Step 3: Run test to verify it passes typecheck**

Run: `pnpm vitest run _lib/trace.test.ts`
Expected: PASS (the field is optional; existing tests still work).

- [ ] **Step 4: Compute toolsHash in trace-bridge.ts**

Modify `_lib/trace-bridge.ts` to compute a stable hash of registered tool names at session start.

Add a helper near the top:

```typescript
import { createHash } from "node:crypto";

function computeToolsHash(toolNames: string[]): string {
  const sorted = [...toolNames].sort();
  const h = createHash("sha1");
  for (const n of sorted) h.update(n + "\n");
  return "sha1:" + h.digest("hex").slice(0, 12);
}
```

In `attachBridge`, capture the tools hash on `session_start` and stash it on the bridge closure:

```typescript
function attachBridge(pi: ExtensionAPI, trace: Trace): void {
  const turnStarts = new Map<number, number>();
  const toolStarts = new Map<string, number>();
  let toolsHash: string | undefined;

  pi.on("session_start", () => {
    try {
      toolsHash = computeToolsHash(pi.getActiveTools());
    } catch {
      toolsHash = undefined;
    }
  });

  // ... existing turn_start handler unchanged ...

  pi.on("turn_end", async (event) => {
    const start = turnStarts.get(event.turnIndex) ?? Date.now();
    turnStarts.delete(event.turnIndex);
    const msg = event.message;
    if (msg?.role === "assistant" && msg.usage) {
      trace.record({
        type: "turn_end",
        ts: Date.now(),
        turnIndex: event.turnIndex,
        durationMs: Date.now() - start,
        usage: msg.usage,
        toolsHash,
      });
    }
  });

  // ... rest unchanged ...
}
```

- [ ] **Step 5: Run full suite**

Run: `pnpm test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add _lib/trace.ts _lib/trace-bridge.ts _lib/trace.test.ts
git commit -m "feat(trace): turn_end events carry stable toolsHash"
```

---

## Task 2.4: Add `/oracle export-trace [path]` subcommand

**Files:**
- Modify: `oracle-status-bar/index.ts` — extend the `/oracle` command handler
- Create: `oracle-status-bar/trace-export.test.ts`

- [ ] **Step 1: Write the failing test**

Create `oracle-status-bar/trace-export.test.ts`:

```typescript
import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Trace } from "../_lib/trace";
import { writeTraceExport } from "./index";

describe("writeTraceExport", () => {
  it("writes JSONL events to the given path", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-trace-"));
    const file = join(dir, "trace.jsonl");
    const trace = new Trace();
    trace.record({
      type: "turn_end",
      ts: 1,
      turnIndex: 0,
      durationMs: 1,
      usage: {
        input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    });
    await writeTraceExport(trace, file);
    const contents = readFileSync(file, "utf8");
    expect(contents).toContain('"type":"turn_end"');
    rmSync(dir, { recursive: true, force: true });
  });

  it("returns the resolved path and event count", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-trace-"));
    const file = join(dir, "trace.jsonl");
    const trace = new Trace();
    trace.record({ type: "turn_start", ts: 1, turnIndex: 0 });
    const r = await writeTraceExport(trace, file);
    expect(r).toEqual({ path: file, events: 1 });
    rmSync(dir, { recursive: true, force: true });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run oracle-status-bar/trace-export.test.ts`
Expected: FAIL with `writeTraceExport is not exported`.

- [ ] **Step 3: Implement `writeTraceExport`**

Add to `oracle-status-bar/index.ts` near the top:

```typescript
import { writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve as pathResolve } from "node:path";
import type { Trace } from "../_lib/trace";

export interface WriteTraceResult {
  path: string;
  events: number;
}

export async function writeTraceExport(trace: Trace, target: string): Promise<WriteTraceResult> {
  const abs = pathResolve(target);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, trace.toJsonl(), "utf8");
  return { path: abs, events: trace.snapshot().length };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run oracle-status-bar/trace-export.test.ts`
Expected: PASS.

- [ ] **Step 5: Wire into the `/oracle` slash command**

Locate `pi.registerCommand("oracle", {...})` in `oracle-status-bar/index.ts`. Inside its `handler`, parse the first arg and handle `export-trace`:

```typescript
const sub = args.trim().split(/\s+/, 1)[0]?.toLowerCase() ?? "";
const tail = args.trim().slice(sub.length).trim();

if (sub === "export-trace") {
  const target = tail || `oracle-trace-${Date.now()}.jsonl`;
  const r = await writeTraceExport(getSharedTrace(pi), target);
  const msg = `Wrote ${r.events} events to ${r.path}`;
  if (ctx.hasUI) ctx.ui.notify(msg, "info");
  else process.stdout.write(msg + "\n");
  return;
}
```

Add `getSharedTrace` to the imports:

```typescript
import { getSharedTrace } from "../_lib";
```

- [ ] **Step 6: Update the `/oracle` argument completions**

Find the `getArgumentCompletions` (if present) in the oracle command registration and add `"export-trace"`:

```typescript
getArgumentCompletions: (prefix: string) =>
  ["minimal", "full", "stats", "dashboard", "export-trace"]
    .filter((v) => v.startsWith(prefix))
    .map((value) => ({ value, label: value })),
```

- [ ] **Step 7: Commit**

```bash
git add oracle-status-bar/index.ts oracle-status-bar/trace-export.test.ts
git commit -m "feat(oracle): /oracle export-trace writes JSONL trace to a file"
```

---

## Task 2.5: Update oracle-status-bar README

**Files:**
- Modify: `oracle-status-bar/README.md`

- [ ] **Step 1: Add the new subcommand row**

Open `oracle-status-bar/README.md`. In the Commands table, add the row:

```markdown
| `export-trace [path]` | — | Write all Trace events to a JSONL file (default `./oracle-trace-<ts>.jsonl`) |
```

- [ ] **Step 2: Commit**

```bash
git add oracle-status-bar/README.md
git commit -m "docs(oracle): document /oracle export-trace"
```

---

## Done condition

- [ ] `pnpm test` passes.
- [ ] `/oracle export-trace /tmp/t.jsonl` writes a JSONL file with one event per line.
- [ ] Each `turn_end` line in the JSONL output includes a `toolsHash` of the form `sha1:<12-hex-chars>`.
- [ ] If Plan 01 has landed, the `toolsHash` stays constant across goal mode changes within a single session.
- [ ] `Trace.summary()` returns a single line under 200 chars including `turns`, `tools`, `errors`, `cache-hit%`, `in`, `out`, `cost`.

## Rollback

```bash
git revert <commits from this plan>
```

No state migration; the trace ring buffer is in-memory only.
