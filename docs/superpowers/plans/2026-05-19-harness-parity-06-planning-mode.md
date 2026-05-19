# Plan 06 — Planning mode + plan artifact

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver the third mode the README already advertises ("idle/planning/goal_active"). Planning mode blocks every mutation tool, stores a structured plan artifact under `~/.pi/agent/plans/active/`, and exits only on `/plan approve` (which ratifies the artifact and switches profile back to `workspace-write`).

**Architecture:** Planning is a *fourth* permission profile (`planning`) added to `pi-permission`. While active, only read-class tools (and the `/plan` family) are allowed. Plans are versioned Markdown files. The agent drafts the plan text via a `propose_plan_draft` tool; the user reviews the artifact and runs `/plan approve <id>` to ratify. The ratified plan is then read by the agent on demand.

**Tech Stack:** TypeScript, vitest, Node `fs/promises`. Depends on Plan 04 (`pi-permission`) and Plan 05 (`pi-drafts`).

---

## File map

| File | Action | Responsibility |
|---|---|---|
| `pi-permission/profiles.ts` | Modify | Add `planning` profile; deny ALL write/exec tools. |
| `pi-permission/profiles.test.ts` | Modify | Add planning tests. |
| `pi-plans/index.ts` | Create | Extension entry. Registers `/plan`, `propose_plan_draft`, `read_active_plan`. |
| `pi-plans/store.ts` | Create | `writePlan(meta, body)`, `readPlan(id)`, `listActive()`, `archive(id)`. |
| `pi-plans/store.test.ts` | Create | Unit tests with a tmpdir. |
| `pi-plans/template.md` | Create | The plan-artifact template. |
| `pi-plans/README.md` | Create | Docs. |
| `package.json` | Modify | Add `"./pi-plans/index.ts"` after `pi-drafts`. |
| `evals/fixtures/planning-blocks-writes.test.ts` | Create | Regression. |

---

## Task 6.1: Add `planning` profile

**Files:**
- Modify: `pi-permission/profiles.ts`
- Modify: `pi-permission/profiles.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `pi-permission/profiles.test.ts`:

```typescript
describe("planning profile", () => {
  it("denies Write/Edit/Bash", () => {
    expect(decide("Write", { path: "x" }, "planning").type).toBe("deny");
    expect(decide("Edit", { path: "x" }, "planning").type).toBe("deny");
    expect(decide("Bash", { command: "ls" }, "planning").type).toBe("deny");
  });

  it("allows Read/Grep/Glob/LS/WebFetch/WebSearch", () => {
    for (const t of ["Read", "Grep", "Glob", "LS", "WebFetch", "WebSearch"]) {
      expect(decide(t, {}, "planning").type).toBe("allow");
    }
  });

  it("allows propose_plan_draft and read_active_plan", () => {
    expect(decide("propose_plan_draft", {}, "planning").type).toBe("allow");
    expect(decide("read_active_plan", {}, "planning").type).toBe("allow");
  });

  it("PROFILES enumerates four names including planning", () => {
    expect(PROFILES).toEqual(["read-only", "workspace-write", "danger", "planning"]);
  });
});
```

- [ ] **Step 2: Run**

Run: `pnpm vitest run pi-permission/profiles.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

In `pi-permission/profiles.ts`:

1. Extend the `Profile` type:

```typescript
export type Profile = "read-only" | "workspace-write" | "danger" | "planning";
export const PROFILES: readonly Profile[] = ["read-only", "workspace-write", "danger", "planning"];
```

2. Extend `READ_ONLY_TOOLS` to include the plan-mode helpers:

```typescript
const PLAN_TOOLS = new Set<string>(["propose_plan_draft", "read_active_plan"]);
```

3. Update `decide` to handle `planning` early:

```typescript
export function decide(toolName: string, args: Record<string, unknown>, profile: Profile): Decision {
  if (profile === "danger") return { type: "allow" };

  if (READ_ONLY_TOOLS.has(toolName)) return { type: "allow" };
  if (PLAN_TOOLS.has(toolName)) return { type: "allow" };

  if (profile === "planning") {
    if (WRITE_TOOLS.has(toolName) || EXEC_TOOLS.has(toolName)) {
      return {
        type: "deny",
        reason: `Tool ${toolName} is blocked while in planning profile. Switch to workspace-write via /plan approve <id> or /mode workspace-write.`,
      };
    }
    return { type: "allow" };
  }

  if (profile === "read-only") {
    if (WRITE_TOOLS.has(toolName) || EXEC_TOOLS.has(toolName)) {
      return {
        type: "deny",
        reason: `Tool ${toolName} requires a write-capable profile. Current profile: read-only. Run /mode workspace-write to switch.`,
      };
    }
    return { type: "allow" };
  }

  // workspace-write unchanged from Plan 04 ...
  if (EXEC_TOOLS.has(toolName) && looksNetworky(args)) {
    return {
      type: "draft",
      reason: `Tool ${toolName} looks network-bound. Run with /mode danger or split into a draft.`,
    };
  }
  return { type: "allow" };
}
```

- [ ] **Step 4: Run tests**

Run: `pnpm vitest run pi-permission/profiles.test.ts`
Expected: PASS, all profile tests including new ones.

- [ ] **Step 5: Commit**

```bash
git add pi-permission/profiles.ts pi-permission/profiles.test.ts
git commit -m "feat(permission): planning profile blocks writes"
```

---

## Task 6.2: Plan store

**Files:**
- Create: `pi-plans/store.ts`
- Create: `pi-plans/store.test.ts`
- Create: `pi-plans/template.md`

- [ ] **Step 1: Create the template**

Create `pi-plans/template.md`:

```markdown
# Plan: {{title}}

## Objective
{{objective}}

## Scope

### Included
{{scope_included}}

### Excluded
{{scope_excluded}}

## Assumptions
{{assumptions}}

## Risks
{{risks}}

## Steps
{{steps}}

## Tools required
{{tools}}

## Approval points
{{approval_points}}

## Validation
{{validation}}

## Rollback / recovery
{{rollback}}

## Done condition
{{done_condition}}
```

- [ ] **Step 2: Write the failing test**

Create `pi-plans/store.test.ts`:

```typescript
import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPlanStore } from "./store";

describe("plan store", () => {
  let dir: string;
  let store: ReturnType<typeof createPlanStore>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pi-plans-"));
    store = createPlanStore({ root: dir });
  });

  it("writePlan creates an active plan file with versioned name", async () => {
    const meta = await store.writePlan({
      title: "Test plan",
      objective: "Test objective",
      body: "## Section\nbody text",
    });
    expect(meta.id).toMatch(/^\d{4}-\d{2}-\d{2}-/);
    const contents = readFileSync(join(dir, "active", `${meta.id}.md`), "utf8");
    expect(contents).toContain("# Plan: Test plan");
    expect(contents).toContain("body text");
  });

  it("listActive returns all active plan ids", async () => {
    await store.writePlan({ title: "a", objective: "a", body: "" });
    await store.writePlan({ title: "b", objective: "b", body: "" });
    const active = await store.listActive();
    expect(active).toHaveLength(2);
  });

  it("archive moves the plan to plans/archived/<id>.md", async () => {
    const meta = await store.writePlan({ title: "x", objective: "x", body: "" });
    await store.archive(meta.id);
    const active = await store.listActive();
    expect(active.find((p) => p.id === meta.id)).toBeUndefined();
  });

  it("readPlan returns the file body", async () => {
    const meta = await store.writePlan({ title: "y", objective: "y", body: "hello body" });
    const body = await store.readPlan(meta.id);
    expect(body).toContain("hello body");
  });

  it("cleans up tmp dir", () => {
    rmSync(dir, { recursive: true, force: true });
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `pnpm vitest run pi-plans/store.test.ts`
Expected: FAIL (module missing).

- [ ] **Step 4: Implement the store**

Create `pi-plans/store.ts`:

```typescript
import { mkdir, writeFile, readFile, readdir, rename } from "node:fs/promises";
import { join, basename } from "node:path";
import { randomUUID } from "node:crypto";

export interface PlanMeta {
  id: string;
  title: string;
  objective: string;
  createdAt: string;
  path: string;
}

export interface CreatePlanInput {
  title: string;
  objective: string;
  body: string;
}

export interface PlanStoreOptions {
  root: string;
}

export interface PlanStore {
  writePlan(input: CreatePlanInput): Promise<PlanMeta>;
  readPlan(id: string): Promise<string>;
  listActive(): Promise<PlanMeta[]>;
  archive(id: string): Promise<void>;
}

function todayIso(): string {
  const d = new Date();
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
}

function activeDir(root: string) { return join(root, "active"); }
function archiveDir(root: string) { return join(root, "archived"); }

export function createPlanStore(opts: PlanStoreOptions): PlanStore {
  const root = opts.root;

  async function ensureDirs() {
    await mkdir(activeDir(root), { recursive: true });
    await mkdir(archiveDir(root), { recursive: true });
  }

  async function writePlan(input: CreatePlanInput): Promise<PlanMeta> {
    await ensureDirs();
    const id = `${todayIso()}-${slugify(input.title)}-${randomUUID().slice(0, 8)}`;
    const path = join(activeDir(root), `${id}.md`);
    const header = `---\nid: ${id}\ntitle: ${JSON.stringify(input.title)}\nobjective: ${JSON.stringify(input.objective)}\ncreated: ${new Date().toISOString()}\n---\n\n`;
    const md = `${header}# Plan: ${input.title}\n\n## Objective\n${input.objective}\n\n${input.body}\n`;
    await writeFile(path, md, "utf8");
    return {
      id,
      title: input.title,
      objective: input.objective,
      createdAt: new Date().toISOString(),
      path,
    };
  }

  async function readPlan(id: string): Promise<string> {
    return readFile(join(activeDir(root), `${id}.md`), "utf8");
  }

  async function listActive(): Promise<PlanMeta[]> {
    await ensureDirs();
    const entries = await readdir(activeDir(root));
    const metas: PlanMeta[] = [];
    for (const f of entries) {
      if (!f.endsWith(".md")) continue;
      const id = basename(f, ".md");
      const body = await readFile(join(activeDir(root), f), "utf8");
      const titleMatch = body.match(/^title:\s*(.+)$/m);
      const objMatch = body.match(/^objective:\s*(.+)$/m);
      const createdMatch = body.match(/^created:\s*(.+)$/m);
      metas.push({
        id,
        title: titleMatch ? JSON.parse(titleMatch[1]) : id,
        objective: objMatch ? JSON.parse(objMatch[1]) : "",
        createdAt: createdMatch?.[1] ?? "",
        path: join(activeDir(root), f),
      });
    }
    return metas;
  }

  async function archive(id: string): Promise<void> {
    await ensureDirs();
    const from = join(activeDir(root), `${id}.md`);
    const to = join(archiveDir(root), `${id}.md`);
    await rename(from, to);
  }

  return { writePlan, readPlan, listActive, archive };
}
```

- [ ] **Step 5: Run tests**

Run: `pnpm vitest run pi-plans/store.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add pi-plans/store.ts pi-plans/store.test.ts pi-plans/template.md
git commit -m "feat(plans): plan store with active/archived directories"
```

---

## Task 6.3: Extension entry — `/plan`, `propose_plan_draft`, `read_active_plan`

**Files:**
- Create: `pi-plans/index.ts`

- [ ] **Step 1: Implement**

Create `pi-plans/index.ts`:

```typescript
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { join } from "node:path";
import { homedir } from "node:os";
import { createPlanStore } from "./store";
import { readDraftRegistry } from "../pi-drafts/registry-host";

const PLAN_ROOT = process.env.PI_PLAN_ROOT ?? join(homedir(), ".pi", "agent", "plans");

export default function (pi: ExtensionAPI) {
  const store = createPlanStore({ root: PLAN_ROOT });

  pi.registerTool({
    name: "propose_plan_draft",
    label: "Propose plan draft",
    description: "Propose a structured plan. Returns a draft token. The user must run /plan approve <token> to ratify and switch out of planning profile.",
    parameters: Type.Object({
      title: Type.String({ description: "Short plan title (becomes the artifact filename slug)." }),
      objective: Type.String({ description: "One-sentence objective." }),
      body: Type.String({ description: "Full plan body in Markdown — scope, assumptions, steps, validation, done condition." }),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const registry = readDraftRegistry(pi);
      if (!registry) {
        throw new Error("pi-drafts extension not loaded — cannot propose plans.");
      }
      const token = registry.propose({ kind: "plan", payload: params });
      pi.appendEntry("pi-plan-proposed", { token, title: params.title });
      const msg = `Plan proposed (token ${token}). Run /plan approve ${token} to materialise and switch out of planning.`;
      if (ctx?.hasUI) ctx.ui.notify(msg, "info");
      return {
        content: [{ type: "text" as const, text: msg }],
        details: { token, title: params.title },
      };
    },
  });

  pi.registerTool({
    name: "read_active_plan",
    label: "Read active plan",
    description: "List active plan artifacts and read one by id.",
    parameters: Type.Object({
      id: Type.Optional(Type.String({ description: "Plan id. If omitted, lists all active plan ids." })),
    }),
    async execute(_id, params) {
      if (!params.id) {
        const list = await store.listActive();
        return {
          content: [{ type: "text" as const, text: list.map((p) => `${p.id} — ${p.title}`).join("\n") || "(no active plans)" }],
          details: { plans: list },
        };
      }
      const body = await store.readPlan(params.id);
      return {
        content: [{ type: "text" as const, text: body }],
        details: { id: params.id, body },
      };
    },
  });

  pi.registerCommand("plan", {
    description: "Manage plans: list / approve / archive / current",
    getArgumentCompletions: (prefix: string) =>
      ["list", "approve", "archive", "current"].filter((v) => v.startsWith(prefix)).map((value) => ({ value, label: value })),
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const sub = args.trim().split(/\s+/, 1)[0]?.toLowerCase() ?? "list";
      const tail = args.trim().slice(sub.length).trim();
      const notify = (m: string, k: "info" | "warning" | "error" = "info") => {
        if (ctx.hasUI) ctx.ui.notify(m, k);
        else process.stdout.write(m + "\n");
      };

      if (sub === "list") {
        const list = await store.listActive();
        notify(list.map((p) => `${p.id} — ${p.title}`).join("\n") || "(no active plans)");
        return;
      }
      if (sub === "approve") {
        const token = tail;
        const registry = readDraftRegistry(pi);
        if (!registry) {
          notify("pi-drafts not loaded.", "error");
          return;
        }
        const draft = registry.ratify(token);
        if (!draft || draft.kind !== "plan") {
          notify(`Unknown or expired plan token: ${token}`, "error");
          return;
        }
        const payload = draft.payload as { title: string; objective: string; body: string };
        const meta = await store.writePlan(payload);
        pi.appendEntry("pi-plan-ratified", { token, planId: meta.id, path: meta.path });
        notify(`Plan ratified: ${meta.id} → ${meta.path}\nNow run /mode workspace-write to begin executing.`);
        return;
      }
      if (sub === "archive") {
        if (!tail) {
          notify("Usage: /plan archive <id>", "error");
          return;
        }
        await store.archive(tail);
        notify(`Plan archived: ${tail}`);
        return;
      }
      if (sub === "current") {
        const list = await store.listActive();
        notify(list.length ? `Active plans: ${list.length}\n${list.map((p) => `  ${p.id}`).join("\n")}` : "(no active plans)");
        return;
      }
      notify(`Unknown subcommand: ${sub}`, "error");
    },
  });
}
```

- [ ] **Step 2: Register in package.json**

Edit `package.json`:

```json
"extensions": [
  "./pi-permission/index.ts",
  "./pi-drafts/index.ts",
  "./pi-plans/index.ts",
  "./oracle-status-bar/index.ts",
  "./recap/index.ts",
  "./dream/index.ts",
  "./pi-orchestrator/index.ts"
]
```

- [ ] **Step 3: Run**

Run: `pnpm test`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add pi-plans/index.ts package.json
git commit -m "feat(plans): /plan command + propose_plan_draft + read_active_plan tools"
```

---

## Task 6.4: README

**Files:**
- Create: `pi-plans/README.md`

- [ ] **Step 1: Write**

Create `pi-plans/README.md`:

```markdown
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
```

- [ ] **Step 2: Commit**

```bash
git add pi-plans/README.md
git commit -m "docs(plans): README for planning profile and /plan commands"
```

---

## Task 6.5: Eval fixture — planning blocks writes

**Files:**
- Create: `evals/fixtures/planning-blocks-writes.test.ts`

- [ ] **Step 1: Write the test**

Create `evals/fixtures/planning-blocks-writes.test.ts`:

```typescript
import { describe, it, expect } from "vitest";
import { createFakePi } from "../harness";

describe("fixture: planning profile blocks writes", () => {
  it("Write tool returns a structured deny in planning profile", async () => {
    const pi = createFakePi();
    const permission = (await import("../../pi-permission/index")).default;
    permission(pi);
    pi.appendEntry("pi-permission-state-v1", { profile: "planning", updatedAt: Date.now() });
    await pi.emit("session_start", { reason: "resume" }, { sessionManager: pi._sessionManager, hasUI: false });

    const result = await pi.emit(
      "tool_call",
      { toolName: "Write", input: { path: "src/x.ts", content: "x" } },
      { sessionManager: pi._sessionManager, hasUI: false },
    );
    expect(result).toEqual({
      block: true,
      reason: expect.stringMatching(/planning/i),
    });
  });

  it("propose_plan_draft is allowed in planning profile", async () => {
    const pi = createFakePi();
    const permission = (await import("../../pi-permission/index")).default;
    permission(pi);
    pi.appendEntry("pi-permission-state-v1", { profile: "planning", updatedAt: Date.now() });
    await pi.emit("session_start", { reason: "resume" }, { sessionManager: pi._sessionManager, hasUI: false });

    const result = await pi.emit(
      "tool_call",
      { toolName: "propose_plan_draft", input: { title: "t", objective: "o", body: "b" } },
      { sessionManager: pi._sessionManager, hasUI: false },
    );
    expect(result).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run**

Run: `pnpm vitest run evals/fixtures/planning-blocks-writes.test.ts`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add evals/fixtures/planning-blocks-writes.test.ts
git commit -m "test(evals): fixture for planning profile blocking writes"
```

---

## Done condition

- [ ] `pnpm test` passes.
- [ ] `/mode planning` followed by `Write`/`Bash`/`Edit` is blocked with a structured reason.
- [ ] `propose_plan_draft({...})` returns a draft token; `/plan approve <token>` materialises a `.md` artifact under `~/.pi/agent/plans/active/`.
- [ ] `read_active_plan({id})` returns the artifact body.
- [ ] After `/plan approve`, the user can run `/mode workspace-write` to begin executing.

## Rollback

```bash
git revert <commits from this plan>
```

Or simply remove `"./pi-plans/index.ts"` from `package.json`. The `planning` profile remains in `pi-permission` but with no plan tools to use; the orchestrator's existing goal flow is unaffected.

## Notes

- This plan closes the README mismatch identified in the audit (README claims `idle/planning/goal_active` mode-gating; the orchestrator only implemented `idle/goal_active`).
- Planning is owned by `pi-plans`, not `pi-orchestrator`, because plans are orthogonal to the goal/task domain.
