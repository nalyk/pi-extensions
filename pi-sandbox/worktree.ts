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
  const result = await runGit(path, ["diff", "HEAD"]);
  if (result.code !== 0) {
    throw new Error(`git diff failed: ${result.stderr}`);
  }
  const untracked = await runGit(path, ["ls-files", "--others", "--exclude-standard"]);
  return result.stdout + (untracked.stdout ? "\n--- untracked ---\n" + untracked.stdout : "");
}
