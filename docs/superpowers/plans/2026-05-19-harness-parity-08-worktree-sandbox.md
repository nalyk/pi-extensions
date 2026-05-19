# Plan 08 — Worktree sandbox primitive

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Provide a `SandboxedTry` tool that creates a fresh `git worktree`, runs a bounded sequence of inner actions inside it via a subagent, and either merges the diff back or destroys the worktree.

**Architecture:** A new extension `pi-sandbox/` registers `SandboxedTry({task, allowedTools, budget})`. It calls `git worktree add` into a temp dir, dispatches `SubagentRun` (Plan 07) with `cwd` pointing at the worktree, then returns a diff summary plus a token. `/sandbox merge <token>` applies the diff; `/sandbox discard <token>` runs `git worktree remove`. The diff is wrapped in `<untrusted-content>` because the subagent might have written hostile content.

**Tech Stack:** TypeScript, vitest, Node `child_process`. Depends on Plan 07 (`pi-subagent`).

---

## File map

| File | Action | Responsibility |
|---|---|---|
| `pi-sandbox/index.ts` | Create | Extension entry. |
| `pi-sandbox/worktree.ts` | Create | `createWorktree(repo, branch)`, `removeWorktree(path)`, `diffWorktree(path)`. |
| `pi-sandbox/worktree.test.ts` | Create | Unit tests using a real git repo in a tmpdir. |
| `pi-sandbox/README.md` | Create | Docs. |
| `package.json` | Modify | Add `"./pi-sandbox/index.ts"`. |
| `evals/fixtures/sandbox-isolation.test.ts` | Create | Regression. |

---

## Task 8.1: Worktree helpers

**Files:**
- Create: `pi-sandbox/worktree.ts`
- Create: `pi-sandbox/worktree.test.ts`

- [ ] **Step 1: Write the failing test**

Create `pi-sandbox/worktree.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { execSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createWorktree, removeWorktree, diffWorktree } from "./worktree";

describe("worktree helpers", () => {
  let repo: string;

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "pi-sandbox-repo-"));
    execSync("git init -q", { cwd: repo });
    execSync('git config user.email "t@t.t" && git config user.name "t"', { cwd: repo, shell: "/bin/bash" });
    writeFileSync(join(repo, "README.md"), "hello\n");
    execSync("git add . && git commit -q -m init", { cwd: repo, shell: "/bin/bash" });
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  it("createWorktree creates a fresh worktree at the requested path", async () => {
    const wt = await createWorktree(repo, "sbx-test");
    expect(existsSync(join(wt.path, "README.md"))).toBe(true);
    await removeWorktree(repo, wt.path);
  });

  it("diffWorktree reports added/modified files", async () => {
    const wt = await createWorktree(repo, "sbx-diff");
    writeFileSync(join(wt.path, "new-file.txt"), "added\n");
    writeFileSync(join(wt.path, "README.md"), "modified\n");
    const diff = await diffWorktree(repo, wt.path);
    expect(diff).toContain("new-file.txt");
    expect(diff).toContain("README.md");
    await removeWorktree(repo, wt.path);
  });

  it("removeWorktree cleans up the worktree directory", async () => {
    const wt = await createWorktree(repo, "sbx-remove");
    expect(existsSync(wt.path)).toBe(true);
    await removeWorktree(repo, wt.path);
    expect(existsSync(wt.path)).toBe(false);
  });
});
```

- [ ] **Step 2: Run**

Run: `pnpm vitest run pi-sandbox/worktree.test.ts`
Expected: FAIL (module missing).

- [ ] **Step 3: Implement**

Create `pi-sandbox/worktree.ts`:

```typescript
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface Worktree {
  path: string;
  branch: string;
}

async function runGit(repo: string, args: string[]): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, { cwd: repo, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d.toString(); });
    child.stderr.on("data", (d) => { stderr += d.toString(); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ stdout, stderr, code: code ?? -1 }));
  });
}

export async function createWorktree(repo: string, branchSuffix: string): Promise<Worktree> {
  const path = mkdtempSync(join(tmpdir(), `pi-sandbox-${branchSuffix}-`));
  const branch = `sandbox/${branchSuffix}-${Date.now().toString(36)}`;
  const result = await runGit(repo, ["worktree", "add", "-b", branch, path]);
  if (result.code !== 0) {
    throw new Error(`git worktree add failed: ${result.stderr}`);
  }
  return { path, branch };
}

export async function removeWorktree(repo: string, path: string): Promise<void> {
  const result = await runGit(repo, ["worktree", "remove", "--force", path]);
  if (result.code !== 0) {
    throw new Error(`git worktree remove failed: ${result.stderr}`);
  }
}

export async function diffWorktree(repo: string, path: string): Promise<string> {
  // We diff the worktree against its parent commit.
  const result = await runGit(path, ["diff", "HEAD"]);
  if (result.code !== 0) {
    throw new Error(`git diff failed: ${result.stderr}`);
  }
  // Also include untracked files.
  const untracked = await runGit(path, ["ls-files", "--others", "--exclude-standard"]);
  return result.stdout + (untracked.stdout ? "\n--- untracked ---\n" + untracked.stdout : "");
}
```

- [ ] **Step 4: Run**

Run: `pnpm vitest run pi-sandbox/worktree.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add pi-sandbox/worktree.ts pi-sandbox/worktree.test.ts
git commit -m "feat(sandbox): worktree create/diff/remove helpers"
```

---

## Task 8.2: Extension entry — `SandboxedTry` tool + `/sandbox` commands

**Files:**
- Create: `pi-sandbox/index.ts`

- [ ] **Step 1: Implement**

Create `pi-sandbox/index.ts`:

```typescript
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import { spawn } from "node:child_process";
import { createWorktree, diffWorktree, removeWorktree } from "./worktree";
import { runSubagent } from "../pi-subagent/run";
import { wrapUntrusted, readDraftRegistry } from "../_lib";

async function detectRepoRoot(cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d.toString(); });
    child.on("close", (code) => resolve(code === 0 ? out.trim() : null));
    child.on("error", () => resolve(null));
  });
}

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "SandboxedTry",
    label: "Sandboxed try",
    description: "Create a git worktree, run a subagent inside it, return a diff summary plus a token. The diff is NOT applied to the main worktree unless /sandbox merge <token> is run.",
    promptGuidelines: [
      "Use SandboxedTry when an action could be hard to undo and you want a rollback boundary.",
      "Tell the subagent what files it should modify; that scope ends up in the diff.",
      "After this returns, surface the diff to the user. They decide /sandbox merge or /sandbox discard.",
    ],
    parameters: Type.Object({
      task: Type.String(),
      allowedTools: Type.Array(Type.String()),
      budget: Type.Object({
        maxWallClockMs: Type.Integer({ minimum: 1_000, maximum: 30 * 60_000, default: 10 * 60_000 }),
        maxCostUsd: Type.Number({ minimum: 0.05, maximum: 10, default: 1.0 }),
      }),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const cwd = ctx?.cwd ?? process.cwd();
      const repo = await detectRepoRoot(cwd);
      if (!repo) {
        throw new Error(`Cannot create sandbox: ${cwd} is not inside a git repository.`);
      }
      const wt = await createWorktree(repo, "try");
      const registry = readDraftRegistry(pi);
      if (!registry) {
        await removeWorktree(repo, wt.path);
        throw new Error("pi-drafts not loaded — cannot stash worktree token.");
      }
      const subResult = await runSubagent({
        task: params.task,
        allowedTools: params.allowedTools,
        budget: params.budget,
        isolation: "worktree",
        cwd: wt.path,
      });
      const diff = await diffWorktree(repo, wt.path);
      const token = registry.propose({
        kind: "sandbox-worktree",
        payload: { worktreePath: wt.path, repoRoot: repo, branch: wt.branch, summary: subResult.summary, diff },
      });
      pi.appendEntry("pi-sandbox-try", {
        token,
        status: subResult.status,
        diffBytes: Buffer.byteLength(diff),
      });
      const wrappedDiff = wrapUntrusted(diff.slice(0, 8000), { source: `sandbox:${wt.branch}` });
      return {
        content: [{ type: "text" as const, text: `Sandbox token: ${token}\n${subResult.summary}\n\n${wrappedDiff}` }],
        details: { token, summary: subResult.summary, status: subResult.status },
      };
    },
  });

  pi.registerCommand("sandbox", {
    description: "Manage sandbox worktrees: merge <token> / discard <token> / list",
    getArgumentCompletions: (prefix: string) =>
      ["merge", "discard", "list"].filter((v) => v.startsWith(prefix)).map((value) => ({ value, label: value })),
    handler: async (args, ctx) => {
      const sub = args.trim().split(/\s+/, 1)[0]?.toLowerCase() ?? "list";
      const tail = args.trim().slice(sub.length).trim();
      const notify = (m: string, k: "info" | "warning" | "error" = "info") => {
        if (ctx.hasUI) ctx.ui.notify(m, k);
        else process.stdout.write(m + "\n");
      };
      const registry = readDraftRegistry(pi);
      if (!registry) {
        notify("pi-drafts not loaded.", "error");
        return;
      }

      if (sub === "list") {
        const pending = registry.pending().filter((d) => d.kind === "sandbox-worktree");
        notify(pending.length ? pending.map((d) => `${d.token}`).join("\n") : "(no sandboxes)");
        return;
      }
      if (sub === "merge") {
        const draft = registry.ratify(tail);
        if (!draft || draft.kind !== "sandbox-worktree") {
          notify(`Unknown or expired sandbox token: ${tail}`, "error");
          return;
        }
        const p = draft.payload as { worktreePath: string; repoRoot: string; branch: string };
        // Merge by cherry-picking the worktree's commits onto the main branch.
        // For simplicity we apply the working-tree diff directly.
        const result = await new Promise<{ code: number; stderr: string }>((resolve) => {
          const child = spawn("git", ["-C", p.repoRoot, "merge", "--no-ff", "--no-edit", p.branch], { stdio: ["ignore", "pipe", "pipe"] });
          let stderr = "";
          child.stderr.on("data", (d) => { stderr += d.toString(); });
          child.on("close", (code) => resolve({ code: code ?? -1, stderr }));
        });
        if (result.code !== 0) {
          notify(`Merge failed: ${result.stderr}`, "error");
          return;
        }
        await removeWorktree(p.repoRoot, p.worktreePath);
        notify(`Merged sandbox ${tail}.`);
        return;
      }
      if (sub === "discard") {
        const draft = registry.ratify(tail);
        if (!draft || draft.kind !== "sandbox-worktree") {
          notify(`Unknown or expired sandbox token: ${tail}`, "error");
          return;
        }
        const p = draft.payload as { worktreePath: string; repoRoot: string; branch: string };
        try { await removeWorktree(p.repoRoot, p.worktreePath); } catch { /* best effort */ }
        notify(`Discarded sandbox ${tail}.`);
        return;
      }
      notify(`Unknown subcommand: ${sub}`, "error");
    },
  });
}
```

- [ ] **Step 2: Register**

Edit `package.json`. Add `"./pi-sandbox/index.ts"` to `pi.extensions`.

- [ ] **Step 3: Commit**

```bash
git add pi-sandbox/index.ts package.json
git commit -m "feat(sandbox): SandboxedTry tool + /sandbox merge/discard"
```

---

## Task 8.3: README

**Files:**
- Create: `pi-sandbox/README.md`

- [ ] **Step 1: Write**

Create `pi-sandbox/README.md`:

```markdown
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
```

- [ ] **Step 2: Commit**

```bash
git add pi-sandbox/README.md
git commit -m "docs(sandbox): README for SandboxedTry and /sandbox"
```

---

## Task 8.4: Eval fixture — sandbox isolates writes

**Files:**
- Create: `evals/fixtures/sandbox-isolation.test.ts`

- [ ] **Step 1: Write**

Create `evals/fixtures/sandbox-isolation.test.ts`:

```typescript
import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createWorktree, diffWorktree, removeWorktree } from "../../pi-sandbox/worktree";

describe("fixture: sandbox isolates writes", () => {
  it("writes inside the worktree do not modify the main repo until merge", async () => {
    const repo = mkdtempSync(join(tmpdir(), "sbx-iso-"));
    try {
      execSync("git init -q && git config user.email t@t.t && git config user.name t", { cwd: repo, shell: "/bin/bash" });
      writeFileSync(join(repo, "f.txt"), "original\n");
      execSync("git add . && git commit -q -m init", { cwd: repo, shell: "/bin/bash" });

      const wt = await createWorktree(repo, "iso");
      writeFileSync(join(wt.path, "f.txt"), "modified\n");

      const mainContent = readFileSync(join(repo, "f.txt"), "utf8");
      expect(mainContent).toBe("original\n"); // main untouched

      const diff = await diffWorktree(repo, wt.path);
      expect(diff).toContain("modified");

      await removeWorktree(repo, wt.path);
      const after = readFileSync(join(repo, "f.txt"), "utf8");
      expect(after).toBe("original\n"); // discard left main untouched
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 2: Run**

Run: `pnpm vitest run evals/fixtures/sandbox-isolation.test.ts`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add evals/fixtures/sandbox-isolation.test.ts
git commit -m "test(evals): fixture for sandbox isolation"
```

---

## Done condition

- [ ] `pnpm test` passes.
- [ ] `SandboxedTry({...})` creates a fresh worktree, runs the subagent, returns a diff token.
- [ ] `/sandbox merge <token>` merges the branch into main and removes the worktree.
- [ ] `/sandbox discard <token>` removes the worktree without modifying main.
- [ ] Manual: run inside a real git repo; verify main worktree is untouched until merge.

## Rollback

```bash
git revert <commits from this plan>
```

Or unregister `pi-sandbox`. Pending worktree dirs may remain in `$TMPDIR`; `git worktree prune` cleans up the metadata.
