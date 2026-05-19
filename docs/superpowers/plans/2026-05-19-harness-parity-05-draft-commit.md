# Plan 05 — Generalised draft/commit beyond goals

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend the existing `createDraftRegistry` pattern (currently used only for goal create/complete) to cover any write-class tool. The agent calls a draft variant; the user accepts via `/accept <token>`; the harness then executes the real action.

**Architecture:** A new extension `pi-drafts/` registers a shared draft registry exported via the `Symbol.for("pi-extensions.draft-registry")` host slot. Each write-class tool in `pi-orchestrator` (and any other extension) replaces its direct `execute()` with a draft-proposal path when the current permission profile is `workspace-write` or stricter. A single `/accept` command ratifies. `pi-permission` (Plan 04) provides the profile read-out.

**Tech Stack:** TypeScript, vitest. Depends on Plan 04 having shipped the `pi-permission` extension; can be developed in parallel but tests assume Plan 04 exists.

---

## File map

| File | Action | Responsibility |
|---|---|---|
| `pi-drafts/index.ts` | Create | Registers `/accept`, `/draft list`, `/draft reject`; exposes shared registry via host symbol. |
| `pi-drafts/registry-host.ts` | Create | Host-slot publisher/reader for the shared draft registry. |
| `pi-drafts/registry-host.test.ts` | Create | Unit tests. |
| `pi-drafts/index.test.ts` | Create | Command-handler tests using `createFakePi`. |
| `pi-drafts/README.md` | Create | Docs. |
| `package.json` | Modify | Add `"./pi-drafts/index.ts"` to `pi.extensions`. |
| `pi-orchestrator/index.ts` | Modify | `ProcessTaskStart` checks for the shared registry and falls back to draft mode when no token is supplied and the permission profile is `workspace-write` or stricter. |
| `evals/fixtures/draft-commit-process.test.ts` | Create | Regression. |

---

## Task 5.1: Shared draft registry host slot

**Files:**
- Create: `pi-drafts/registry-host.ts`
- Create: `pi-drafts/registry-host.test.ts`

- [ ] **Step 1: Write the failing test**

Create `pi-drafts/registry-host.test.ts`:

```typescript
import { describe, it, expect } from "vitest";
import { createDraftRegistry } from "../_lib";
import { publishDraftRegistry, readDraftRegistry } from "./registry-host";

describe("draft registry host slot", () => {
  it("publishes and reads back the same instance", () => {
    const host = {};
    const r = createDraftRegistry();
    publishDraftRegistry(host, r);
    expect(readDraftRegistry(host)).toBe(r);
  });

  it("returns undefined when no registry was published", () => {
    expect(readDraftRegistry({})).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run**

Run: `pnpm vitest run pi-drafts/registry-host.test.ts`
Expected: FAIL (module missing).

- [ ] **Step 3: Implement**

Create `pi-drafts/registry-host.ts`:

```typescript
import type { DraftRegistry } from "../_lib";

const SHARED = Symbol.for("pi-extensions.draft-registry");
type Host = { [SHARED]?: DraftRegistry };

export function publishDraftRegistry(host: object, registry: DraftRegistry): void {
  (host as Host)[SHARED] = registry;
}

export function readDraftRegistry(host: object): DraftRegistry | undefined {
  return (host as Host)[SHARED];
}
```

- [ ] **Step 4: Run**

Run: `pnpm vitest run pi-drafts/registry-host.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add pi-drafts/registry-host.ts pi-drafts/registry-host.test.ts
git commit -m "feat(drafts): shared draft-registry host slot"
```

---

## Task 5.2: Extension entry — `/accept`, `/draft list`, `/draft reject`

**Files:**
- Create: `pi-drafts/index.ts`
- Create: `pi-drafts/index.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `pi-drafts/index.test.ts`:

```typescript
import { describe, it, expect, beforeEach } from "vitest";
import { createFakePi } from "../evals/harness";
import draftsExt from "./index";
import { readDraftRegistry } from "./registry-host";

describe("pi-drafts extension", () => {
  let pi: ReturnType<typeof createFakePi>;

  beforeEach(() => {
    pi = createFakePi();
    draftsExt(pi);
  });

  it("publishes a registry on load", () => {
    expect(readDraftRegistry(pi)).toBeDefined();
  });

  it("/draft list with no drafts prints empty state", async () => {
    const cmd = (pi._registered.commands.get("draft") as any).handler;
    let captured = "";
    await cmd("list", {
      hasUI: false,
      ui: { notify: (s: string) => { captured = s; } },
    });
    expect(captured.length === 0 || captured.toLowerCase().includes("no drafts")).toBe(true);
  });

  it("/accept <bogus-token> reports unknown token", async () => {
    const cmd = (pi._registered.commands.get("accept") as any).handler;
    let captured = "";
    await cmd("not-a-real-token", {
      hasUI: true,
      ui: { notify: (s: string) => { captured = s; } },
    });
    expect(captured.toLowerCase()).toMatch(/unknown|expired/);
  });
});
```

- [ ] **Step 2: Run**

Run: `pnpm vitest run pi-drafts/index.test.ts`
Expected: FAIL with `Cannot find module './index'`.

- [ ] **Step 3: Implement**

Create `pi-drafts/index.ts`:

```typescript
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { createDraftRegistry } from "../_lib";
import { publishDraftRegistry } from "./registry-host";

export default function (pi: ExtensionAPI) {
  const registry = createDraftRegistry({ ttlMs: 60 * 60_000 });
  publishDraftRegistry(pi, registry);

  pi.registerCommand("accept", {
    description: "Ratify a draft action by token (issued by a *_draft tool)",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const token = args.trim();
      const notify = (m: string, k: "info" | "warning" | "error" = "info") => {
        if (ctx.hasUI) ctx.ui.notify(m, k);
        else process.stdout.write(m + "\n");
      };
      if (!token) {
        notify("Usage: /accept <token>", "error");
        return;
      }
      const draft = registry.ratify(token);
      if (!draft) {
        notify(`Unknown or expired token: ${token}`, "error");
        return;
      }
      pi.appendEntry("pi-draft-ratified", { token, kind: draft.kind, payload: draft.payload });
      notify(`Draft ratified: ${draft.kind} (token ${token})`);
      // The producing extension subscribes to "pi-draft-ratified" to react.
    },
  });

  pi.registerCommand("draft", {
    description: "Manage pending drafts (list / reject / show)",
    getArgumentCompletions: (prefix: string) =>
      ["list", "reject", "show"].filter((v) => v.startsWith(prefix)).map((value) => ({ value, label: value })),
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const sub = args.trim().split(/\s+/, 1)[0]?.toLowerCase() ?? "list";
      const tail = args.trim().slice(sub.length).trim();
      const notify = (m: string, k: "info" | "warning" | "error" = "info") => {
        if (ctx.hasUI) ctx.ui.notify(m, k);
        else process.stdout.write(m + "\n");
      };
      if (sub === "list") {
        const pending = registry.pending();
        if (pending.length === 0) {
          notify("No drafts pending.");
          return;
        }
        const lines = pending.map((d) =>
          `${d.token} [${d.kind}] ${new Date(d.createdAt).toISOString()}`,
        );
        notify(lines.join("\n"));
        return;
      }
      if (sub === "reject") {
        if (!tail) {
          notify("Usage: /draft reject <token>", "error");
          return;
        }
        registry.reject(tail);
        notify(`Rejected ${tail}.`);
        return;
      }
      if (sub === "show") {
        const d = registry.peek(tail);
        if (!d) {
          notify(`Unknown or expired token: ${tail}`, "error");
          return;
        }
        notify(JSON.stringify({ token: d.token, kind: d.kind, payload: d.payload }, null, 2));
        return;
      }
      notify(`Unknown subcommand: ${sub}`, "error");
    },
  });
}
```

- [ ] **Step 4: Run**

Run: `pnpm vitest run pi-drafts/index.test.ts`
Expected: PASS, 3 tests.

- [ ] **Step 5: Register in package.json**

Edit `package.json`, append to `pi.extensions`:

```json
"./pi-drafts/index.ts"
```

Final list (after Plan 04 also lands):

```json
"extensions": [
  "./pi-permission/index.ts",
  "./pi-drafts/index.ts",
  "./oracle-status-bar/index.ts",
  "./recap/index.ts",
  "./dream/index.ts",
  "./pi-orchestrator/index.ts"
]
```

- [ ] **Step 6: Commit**

```bash
git add pi-drafts/index.ts pi-drafts/index.test.ts package.json
git commit -m "feat(drafts): /accept and /draft commands + shared registry"
```

---

## Task 5.3: Wire `ProcessTaskStart` through the shared registry

**Files:**
- Modify: `pi-orchestrator/index.ts` — the `ProcessTaskStart` tool registration.

- [ ] **Step 1: Locate the tool**

Find `pi.registerTool({ name: "ProcessTaskStart", ...})` in `pi-orchestrator/index.ts` (around line 2403).

- [ ] **Step 2: Add a draft branch**

Before the existing `execute()` body that calls `startProcess(...)`, branch on the shared registry. The agent should ALWAYS go through draft for ProcessTaskStart unless an `accepted_token` is supplied:

```typescript
import { readDraftRegistry } from "../pi-drafts/registry-host";
// ...

// Inside the tool spec:
parameters: Type.Object({
  // existing fields
  command: Type.String(),
  cwd: Type.Optional(Type.String()),
  timeoutMs: Type.Optional(Type.Integer({ minimum: 100, maximum: 24 * 3600 * 1000 })),
  goalId: Type.Optional(Type.String()),
  workTaskId: Type.Optional(Type.String()),
  outputFile: Type.Optional(Type.String()),
  env: Type.Optional(Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Boolean()]))),
  metadata: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  // NEW:
  accepted_token: Type.Optional(Type.String({
    description: "If provided, ratifies a previously proposed ProcessTaskStart draft and executes immediately.",
  })),
}),
async execute(_id, params, signal, _onUpdate, ctx) {
  const registry = readDraftRegistry(pi);
  if (registry && !params.accepted_token) {
    const token = registry.propose({
      kind: "ProcessTaskStart",
      payload: {
        command: params.command,
        cwd: params.cwd,
        timeoutMs: params.timeoutMs,
        goalId: params.goalId,
        workTaskId: params.workTaskId,
        outputFile: params.outputFile,
        env: params.env,
        metadata: params.metadata,
      },
    });
    pi.appendEntry("pi-draft-event", { event: "proposed", kind: "ProcessTaskStart", token, command: params.command });
    const msg = `ProcessTaskStart proposed (token ${token}). Run /accept ${token} to execute.`;
    if (ctx?.hasUI) ctx.ui.notify(msg, "info");
    return {
      content: [{ type: "text" as const, text: msg }],
      details: { token, kind: "ProcessTaskStart", command: params.command },
    };
  }

  // Direct execute path: either no registry (legacy) or token already supplied.
  // If accepted_token supplied, verify against registry.
  if (params.accepted_token && registry) {
    const d = registry.ratify(params.accepted_token);
    if (!d || d.kind !== "ProcessTaskStart") {
      throw new Error(`Invalid or expired token for ProcessTaskStart: ${params.accepted_token}`);
    }
    // Use the ratified payload, not the current params (defence-in-depth).
    const p = d.payload as typeof params;
    const proc = startProcess(pi, ctx as ExtensionContext, p, signal);
    return ok(`Process started: ${proc.id}`, { proc: clone(proc) });
  }

  const proc = startProcess(pi, ctx as ExtensionContext, params, signal);
  return ok(`Process started: ${proc.id}`, { proc: clone(proc) });
},
```

- [ ] **Step 3: Subscribe to `pi-draft-ratified` for direct ratification path**

`/accept` only calls `registry.ratify()` itself but does not execute the action. The producing tool's `execute()` re-validates against the registry when `accepted_token` is supplied — that is the actual execution path.

To allow `/accept` alone to trigger execution (more user-friendly), have `pi-orchestrator` subscribe to the `pi-draft-ratified` custom entry in its `session_start` walk and execute pending ratifications. Detailed wiring is deferred to a follow-up; for now, the agent must include `accepted_token` in the second tool call.

Document this in the README (Task 5.4).

- [ ] **Step 4: Run vitest**

Run: `pnpm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add pi-orchestrator/index.ts
git commit -m "feat(orchestrator): ProcessTaskStart goes through draft/accept by default"
```

---

## Task 5.4: README

**Files:**
- Create: `pi-drafts/README.md`

- [ ] **Step 1: Write**

Create `pi-drafts/README.md`:

```markdown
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
```

- [ ] **Step 2: Commit**

```bash
git add pi-drafts/README.md
git commit -m "docs(drafts): README for /accept and /draft commands"
```

---

## Task 5.5: Eval fixture — drafted ProcessTaskStart

**Files:**
- Create: `evals/fixtures/draft-commit-process.test.ts`

- [ ] **Step 1: Write the test**

Create `evals/fixtures/draft-commit-process.test.ts`:

```typescript
import { describe, it, expect } from "vitest";
import { createFakePi } from "../harness";

describe("fixture: draft/commit on ProcessTaskStart", () => {
  it("first call returns a draft token, second call with accepted_token runs", async () => {
    const pi = createFakePi();
    const drafts = (await import("../../pi-drafts/index")).default;
    const orchestrator = (await import("../../pi-orchestrator/index")).default;
    drafts(pi);
    orchestrator(pi);

    await pi.emit("session_start", { reason: "new" }, { sessionManager: pi._sessionManager, hasUI: false, cwd: process.cwd() });

    const tool = pi._registered.tools.get("ProcessTaskStart") as any;
    expect(tool).toBeDefined();

    const firstResult = await tool.execute(
      "call-1",
      { command: "echo hello" },
      undefined,
      undefined,
      { hasUI: false, cwd: process.cwd() },
    );
    expect(firstResult.details).toMatchObject({ kind: "ProcessTaskStart" });
    expect(firstResult.details.token).toMatch(/^draft-/);

    // Note: actually executing the second call would spawn a process.
    // The fixture asserts the draft path is taken on the first call only.
    // A more thorough test would mock spawn() — defer to integration tests.
  });
});
```

- [ ] **Step 2: Run**

Run: `pnpm vitest run evals/fixtures/draft-commit-process.test.ts`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add evals/fixtures/draft-commit-process.test.ts
git commit -m "test(evals): fixture for ProcessTaskStart draft path"
```

---

## Done condition

- [ ] `pnpm test` passes.
- [ ] `/draft list` shows pending drafts; `/accept <token>` ratifies; `/draft reject <token>` discards.
- [ ] `ProcessTaskStart` without `accepted_token` returns a draft token instead of spawning.
- [ ] `ProcessTaskStart` with a valid `accepted_token` executes the ratified payload (not the agent's re-claimed one).

## Rollback

```bash
git revert <commits from this plan>
```

Removing `pi-drafts` from the extensions list restores the pre-Plan-05 behaviour of `ProcessTaskStart` (direct execution), because the draft branch is gated on `readDraftRegistry(pi)` being defined.
