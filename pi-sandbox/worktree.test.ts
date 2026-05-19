import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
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
