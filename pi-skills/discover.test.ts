import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverSkills } from "./discover";

describe("discoverSkills", () => {
  it("returns name+description+path for each valid SKILL.md", async () => {
    const root = mkdtempSync(join(tmpdir(), "pi-skills-"));
    try {
      mkdirSync(join(root, "alpha"));
      writeFileSync(join(root, "alpha", "SKILL.md"),
        `---\nname: alpha\ndescription: Use when alphabetising things.\n---\n\n# Body`);
      mkdirSync(join(root, "beta"));
      writeFileSync(join(root, "beta", "SKILL.md"),
        `---\nname: beta\ndescription: Use when sorting things.\n---\n\n# Body`);
      mkdirSync(join(root, "no-skill-file"));

      const skills = await discoverSkills(root);
      expect(skills).toHaveLength(2);
      expect(skills.map((s) => s.name).sort()).toEqual(["alpha", "beta"]);
      for (const s of skills) {
        expect(s.path).toMatch(/SKILL\.md$/);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("returns empty array for missing root", async () => {
    expect(await discoverSkills("/nope/this/does/not/exist")).toEqual([]);
  });

  it("skips dirs whose SKILL.md frontmatter is missing name", async () => {
    const root = mkdtempSync(join(tmpdir(), "pi-skills-"));
    try {
      mkdirSync(join(root, "broken"));
      writeFileSync(join(root, "broken", "SKILL.md"), "no frontmatter here");
      expect(await discoverSkills(root)).toHaveLength(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
