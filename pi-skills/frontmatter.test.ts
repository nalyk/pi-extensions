import { describe, it, expect } from "vitest";
import { parseFrontmatter } from "./frontmatter";

describe("parseFrontmatter", () => {
  it("parses minimal frontmatter with name and description", () => {
    const md = `---\nname: my-skill\ndescription: Use when …\n---\n\n# Body`;
    expect(parseFrontmatter(md)).toEqual({
      meta: { name: "my-skill", description: "Use when …" },
      body: "\n# Body",
    });
  });

  it("returns empty meta when no frontmatter", () => {
    const md = "# Just a body";
    expect(parseFrontmatter(md)).toEqual({ meta: {}, body: "# Just a body" });
  });

  it("handles multi-line description quoted with > or |", () => {
    const md = `---\nname: x\ndescription: |\n  line one\n  line two\n---\nbody`;
    const r = parseFrontmatter(md);
    expect(r.meta.description).toBe("line one\nline two");
  });

  it("ignores unknown keys (still returns name + description)", () => {
    const md = `---\nname: x\ndescription: y\nfoo: bar\nmodel: opus\n---\nbody`;
    expect(parseFrontmatter(md).meta.name).toBe("x");
    expect(parseFrontmatter(md).meta.model).toBe("opus");
  });
});
