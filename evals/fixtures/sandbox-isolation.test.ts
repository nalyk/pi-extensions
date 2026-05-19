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
      expect(mainContent).toBe("original\n");

      const diff = await diffWorktree(repo, wt.path);
      expect(diff).toContain("modified");

      await removeWorktree(repo, wt.path);
      const after = readFileSync(join(repo, "f.txt"), "utf8");
      expect(after).toBe("original\n");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
