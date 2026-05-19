import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { spawn } from "node:child_process";
import { createWorktree, diffWorktree, removeWorktree } from "./worktree";
import { runSubagent } from "../pi-subagent/run";
import { wrapUntrusted } from "../_lib";
import { readDraftRegistry } from "../pi-drafts/registry-host";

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
