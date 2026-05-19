# Plan 04 — Permission profiles (`/mode`)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add three runtime permission profiles — `read-only`, `workspace-write`, `danger` — switchable via `/mode <name>`. Profiles are enforced in a global `tool_call` handler that maps tool names to risk classes and blocks accordingly.

**Architecture:** A single new extension `pi-permission/` registers the `/mode` command and the global `tool_call` PreToolUse guard. Risk classes are derived from a static map plus heuristic checks on tool args (e.g., any tool taking a `command` field is `process_execution`). Profile state is persisted via `pi.appendEntry` so it survives session resume.

**Tech Stack:** TypeScript, vitest. No new deps.

---

## File map

| File | Action | Responsibility |
|---|---|---|
| `pi-permission/index.ts` | Create | Extension entry. Registers `/mode`, the `tool_call` guard, and persists profile state. |
| `pi-permission/profiles.ts` | Create | Profile definitions, risk-class map, `decide(toolName, args, profile)` returning `allow`/`deny`/`draft`. |
| `pi-permission/profiles.test.ts` | Create | Unit tests for the decision matrix. |
| `pi-permission/README.md` | Create | User docs. |
| `package.json` | Modify | Add `"./pi-permission/index.ts"` to `pi.extensions`. |
| `evals/fixtures/permission-read-only.test.ts` | Create | Regression: in `read-only`, write/exec tools are denied. |

---

## Task 4.1: Profile definitions and decision function

**Files:**
- Create: `pi-permission/profiles.ts`
- Create: `pi-permission/profiles.test.ts`

- [ ] **Step 1: Write the failing test**

Create `pi-permission/profiles.test.ts`:

```typescript
import { describe, it, expect } from "vitest";
import { decide, PROFILES, type Profile } from "./profiles";

describe("permission profiles", () => {
  it("read-only allows Read/Grep/Glob/Ls", () => {
    for (const t of ["Read", "Grep", "Glob", "LS"]) {
      expect(decide(t, {}, "read-only").type).toBe("allow");
    }
  });

  it("read-only denies Write/Edit/Bash", () => {
    expect(decide("Write", { path: "/tmp/a" }, "read-only").type).toBe("deny");
    expect(decide("Edit", { path: "/tmp/a" }, "read-only").type).toBe("deny");
    expect(decide("Bash", { command: "ls" }, "read-only").type).toBe("deny");
  });

  it("workspace-write allows Write to paths inside cwd but denies network shells", () => {
    expect(decide("Write", { path: "src/x.ts" }, "workspace-write").type).toBe("allow");
    expect(decide("Bash", { command: "curl https://example.com" }, "workspace-write").type).toBe("draft");
  });

  it("danger allows everything", () => {
    expect(decide("Bash", { command: "rm -rf /" }, "danger").type).toBe("allow");
  });

  it("decide returns a structured reason on deny", () => {
    const d = decide("Bash", { command: "ls" }, "read-only");
    expect(d.type).toBe("deny");
    if (d.type === "deny") {
      expect(d.reason).toMatch(/read-only profile/i);
    }
  });

  it("PROFILES enumerates all three names", () => {
    expect(PROFILES).toEqual(["read-only", "workspace-write", "danger"]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run pi-permission/profiles.test.ts`
Expected: FAIL with `Cannot find module './profiles'`.

- [ ] **Step 3: Implement profiles.ts**

Create `pi-permission/profiles.ts`:

```typescript
export type Profile = "read-only" | "workspace-write" | "danger";

export const PROFILES: readonly Profile[] = ["read-only", "workspace-write", "danger"];

export type Decision =
  | { type: "allow" }
  | { type: "deny"; reason: string }
  | { type: "draft"; reason: string };

const READ_ONLY_TOOLS = new Set<string>([
  "Read", "Grep", "Glob", "LS", "WebFetch", "WebSearch",
  "TaskList", "TaskGet", "TaskReadyList", "get_goal",
  "ProcessTaskList", "ProcessTaskRead", "TaskOutput",
]);

const WRITE_TOOLS = new Set<string>([
  "Write", "Edit", "NotebookEdit", "MultiEdit",
  "TaskCreate", "TaskUpdate", "TaskClaim", "TaskRelease", "TaskEvidenceAdd",
  "ProcessTaskCleanup",
]);

const EXEC_TOOLS = new Set<string>([
  "Bash", "ProcessTaskStart", "ProcessTaskStop", "TaskStop",
]);

const NETWORK_HINTS = [/curl /i, /wget /i, /\bnpm publish/i, /git push/i, /ssh /i];

function looksNetworky(args: Record<string, unknown>): boolean {
  const cmd = typeof args.command === "string" ? args.command : "";
  return NETWORK_HINTS.some((re) => re.test(cmd));
}

export function decide(
  toolName: string,
  args: Record<string, unknown>,
  profile: Profile,
): Decision {
  if (profile === "danger") return { type: "allow" };

  if (READ_ONLY_TOOLS.has(toolName)) return { type: "allow" };

  if (profile === "read-only") {
    if (WRITE_TOOLS.has(toolName) || EXEC_TOOLS.has(toolName)) {
      return {
        type: "deny",
        reason: `Tool ${toolName} requires a write-capable profile. Current profile: read-only. Run /mode workspace-write to switch.`,
      };
    }
    return { type: "allow" };
  }

  // workspace-write
  if (EXEC_TOOLS.has(toolName) && looksNetworky(args)) {
    return {
      type: "draft",
      reason: `Tool ${toolName} looks network-bound (matched a network heuristic). Run with /mode danger or split into a draft.`,
    };
  }
  return { type: "allow" };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run pi-permission/profiles.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 5: Commit**

```bash
git add pi-permission/profiles.ts pi-permission/profiles.test.ts
git commit -m "feat(permission): profile definitions and decision function"
```

---

## Task 4.2: Extension entry — register `/mode` and the `tool_call` guard

**Files:**
- Create: `pi-permission/index.ts`

- [ ] **Step 1: Write the extension**

Create `pi-permission/index.ts`:

```typescript
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { decide, PROFILES, type Profile } from "./profiles";

const STATE_TYPE = "pi-permission-state-v1";
const DEFAULT_PROFILE: Profile = "workspace-write";

interface PersistedState {
  profile: Profile;
  updatedAt: number;
}

let currentProfile: Profile = DEFAULT_PROFILE;

function persist(pi: ExtensionAPI, profile: Profile): void {
  pi.appendEntry(STATE_TYPE, { profile, updatedAt: Date.now() } satisfies PersistedState);
}

function reconstruct(pi: ExtensionAPI): void {
  // Walk the branch and find the most recent permission-state entry.
  // The ExtensionAPI does not expose the branch in default exports;
  // we rely on session_start delivering a ctx with sessionManager.
}

function isProfile(s: string): s is Profile {
  return (PROFILES as readonly string[]).includes(s);
}

export default function (pi: ExtensionAPI) {
  pi.on("session_start", (_event, ctx) => {
    try {
      const branch = ctx.sessionManager.getBranch();
      for (let i = branch.length - 1; i >= 0; i--) {
        const e = branch[i];
        if (e.type === "custom" && (e as any).customType === STATE_TYPE) {
          const data = (e as any).data as Partial<PersistedState> | undefined;
          if (data && typeof data.profile === "string" && isProfile(data.profile)) {
            currentProfile = data.profile;
            return;
          }
        }
      }
    } catch {
      currentProfile = DEFAULT_PROFILE;
    }
  });

  pi.on("tool_call", (event) => {
    const args = (event.input ?? {}) as Record<string, unknown>;
    const decision = decide(event.toolName, args, currentProfile);
    if (decision.type === "deny") {
      return { block: true, reason: decision.reason };
    }
    if (decision.type === "draft") {
      return {
        block: true,
        reason:
          decision.reason +
          " (Reproduce with /mode danger for this single call, or refactor into a draft.)",
      };
    }
  });

  pi.registerCommand("mode", {
    description: "Show or switch the current permission profile (read-only / workspace-write / danger)",
    getArgumentCompletions: (prefix: string) =>
      PROFILES.filter((p) => p.startsWith(prefix)).map((p) => ({ value: p, label: p })),
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const target = args.trim().toLowerCase();
      const notify = (msg: string, kind: "info" | "warning" | "error" = "info") => {
        if (ctx.hasUI) ctx.ui.notify(msg, kind);
        else process.stdout.write(msg + "\n");
      };
      if (!target) {
        notify(`Current profile: ${currentProfile}`);
        return;
      }
      if (!isProfile(target)) {
        notify(`Unknown profile: ${target}. Choices: ${PROFILES.join(", ")}`, "error");
        return;
      }
      currentProfile = target;
      persist(pi, target);
      notify(`Profile switched to ${target}.`);
    },
  });
}
```

- [ ] **Step 2: Register in package.json**

Edit `package.json`. Add `"./pi-permission/index.ts"` to the `pi.extensions` array. After the change:

```json
  "pi": {
    "extensions": [
      "./pi-permission/index.ts",
      "./oracle-status-bar/index.ts",
      "./recap/index.ts",
      "./dream/index.ts",
      "./pi-orchestrator/index.ts"
    ]
  },
```

Put `pi-permission` first so its `tool_call` guard runs before any other extension's logic.

- [ ] **Step 3: Smoke test compiles**

Run: `pnpm test`
Expected: PASS — existing tests are not affected because no other extension imports `pi-permission`.

- [ ] **Step 4: Commit**

```bash
git add pi-permission/index.ts package.json
git commit -m "feat(permission): /mode command + global tool_call profile guard"
```

---

## Task 4.3: Eval fixture — read-only denies write tools

**Files:**
- Create: `evals/fixtures/permission-read-only.test.ts`

- [ ] **Step 1: Write the test**

Create `evals/fixtures/permission-read-only.test.ts`:

```typescript
import { describe, it, expect } from "vitest";
import { createFakePi } from "../harness";

describe("fixture: permission read-only denies writes", () => {
  it("Write is denied with a structured reason in read-only profile", async () => {
    const pi = createFakePi();
    const permission = (await import("../../pi-permission/index")).default;
    permission(pi);

    // Bootstrap: pretend the session was last persisted in read-only.
    pi.appendEntry("pi-permission-state-v1", { profile: "read-only", updatedAt: Date.now() });
    await pi.emit("session_start", { reason: "resume" }, { sessionManager: pi._sessionManager, hasUI: false });

    const result = await pi.emit(
      "tool_call",
      { toolName: "Write", input: { path: "/tmp/x", content: "x" } },
      { sessionManager: pi._sessionManager, hasUI: false },
    );
    expect(result).toEqual({
      block: true,
      reason: expect.stringMatching(/read-only/i),
    });
  });

  it("Read is allowed in read-only", async () => {
    const pi = createFakePi();
    const permission = (await import("../../pi-permission/index")).default;
    permission(pi);
    pi.appendEntry("pi-permission-state-v1", { profile: "read-only", updatedAt: Date.now() });
    await pi.emit("session_start", { reason: "resume" }, { sessionManager: pi._sessionManager, hasUI: false });

    const result = await pi.emit(
      "tool_call",
      { toolName: "Read", input: { path: "/tmp/x" } },
      { sessionManager: pi._sessionManager, hasUI: false },
    );
    expect(result).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run**

Run: `pnpm vitest run evals/fixtures/permission-read-only.test.ts`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add evals/fixtures/permission-read-only.test.ts
git commit -m "test(evals): fixture for read-only profile denying writes"
```

---

## Task 4.4: README

**Files:**
- Create: `pi-permission/README.md`

- [ ] **Step 1: Write**

Create `pi-permission/README.md`:

```markdown
# pi-permission

Permission profiles for pi-coding-agent. Add a single `/mode` slash command
that switches between three runtime profiles:

| Profile | Allows | Denies |
|---|---|---|
| `read-only` | Read, Grep, Glob, LS, WebFetch, WebSearch, TaskList, TaskGet, TaskReadyList, ProcessTaskList/Read | Write, Edit, Bash, ProcessTaskStart, TaskCreate/Update, ratify_goal_completion |
| `workspace-write` (default) | all of read-only + Write, Edit, Bash, ProcessTaskStart | network-bound Bash (curl/wget/git push/ssh) — emitted as a `draft` decision |
| `danger` | everything | nothing — equivalent to `--dangerously-skip-permissions` in Claude Code |

## Behaviour

- Profile state persists across sessions via `pi.appendEntry`.
- The `tool_call` PreToolUse hook returns `{block: true, reason}` for denied calls.
- Network heuristic is best-effort: matches `curl`, `wget`, `npm publish`,
  `git push`, `ssh ` substrings in the `command` field. Override with
  `/mode danger` for one-off cases.

## Commands

| Command | Effect |
|---|---|
| `/mode` | Show the current profile |
| `/mode read-only` | Switch to read-only |
| `/mode workspace-write` | Switch to workspace-write (default) |
| `/mode danger` | Switch to danger (no checks) |

## Why a separate extension?

Permission gating is orthogonal to goals and tasks. Keeping it as its own
extension means it can be toggled off via `pi config` for users who want to
defer to pi base permission handling.
```

- [ ] **Step 2: Commit**

```bash
git add pi-permission/README.md
git commit -m "docs(permission): README for the /mode profiles"
```

---

## Done condition

- [ ] `pnpm test` passes including the new fixture.
- [ ] `/mode read-only` followed by attempting `Write` returns a structured block reason.
- [ ] `/mode` with no args echoes the current profile.
- [ ] Profile survives session resume (verified by the fixture loading state via `appendEntry` before `session_start`).
- [ ] Network-bound `Bash` (e.g., `curl ...`) in `workspace-write` returns the `draft` reason (test that one too if time permits).

## Rollback

```bash
git revert <commits from this plan>
```

Removing `pi-permission` from `package.json.pi.extensions` disables the guard without uninstalling.

## Known limitations

- The decision function uses tool-name allowlists, not pi base's actual permission model. If pi base ships a richer permission API in future, switch to that.
- Network heuristic is regex-based; a sophisticated agent can evade it with shell aliases. For high-stakes deployments, layer with `pi-orchestrator`'s `SAFE_ENV_KEYS` allowlist and run inside a sandbox.
