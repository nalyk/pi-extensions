import { describe, it, expect, vi } from "vitest";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePi } from "../harness";

describe("fixture: skill progressive disclosure", () => {
  it("session_start injects a skill-map message containing only name+description", async () => {
    const root = mkdtempSync(join(tmpdir(), "pi-skills-eval-"));
    process.env.PI_SKILLS_ROOT = root;
    try {
      mkdirSync(join(root, "alpha"));
      writeFileSync(join(root, "alpha", "SKILL.md"),
        `---\nname: alpha\ndescription: Use when alphabetising.\n---\n\n# Body\n\nLong long long body that should NOT be in the skill map.\n`.repeat(100));

      const pi = createFakePi();
      const skillsExt = (await import("../../pi-skills/index")).default;
      skillsExt(pi);
      await pi.emit("session_start", { reason: "new" }, { hasUI: false, sessionManager: pi._sessionManager });

      await new Promise((r) => setTimeout(r, 50));

      const sent = pi._sentMessages.find((m) => m.customType === "skill-map");
      expect(sent).toBeDefined();
      expect(sent.content).toContain("alpha: Use when alphabetising");
      expect(sent.content).not.toContain("Long long long body");
    } finally {
      rmSync(root, { recursive: true, force: true });
      delete process.env.PI_SKILLS_ROOT;
    }
  });

  it("Skill tool returns the full body on demand", async () => {
    vi.resetModules();
    const root = mkdtempSync(join(tmpdir(), "pi-skills-eval-"));
    process.env.PI_SKILLS_ROOT = root;
    try {
      mkdirSync(join(root, "beta"));
      const expectedBody = "# Beta body\n\nDetails here.";
      writeFileSync(join(root, "beta", "SKILL.md"),
        `---\nname: beta\ndescription: Use when beta.\n---\n${expectedBody}`);

      const pi = createFakePi();
      const skillsExt = (await import("../../pi-skills/index")).default;
      skillsExt(pi);
      await pi.emit("session_start", { reason: "new" }, { hasUI: false, sessionManager: pi._sessionManager });
      await new Promise((r) => setTimeout(r, 50));

      const tool = pi._registered.tools.get("Skill") as any;
      const result = await tool.execute("call-1", { name: "beta" }, undefined, undefined, { hasUI: false });
      expect(result.content[0].text).toContain("# Beta body");
    } finally {
      rmSync(root, { recursive: true, force: true });
      delete process.env.PI_SKILLS_ROOT;
    }
  });
});
