# Plan 09 — Skill loader

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Discover Agent Skills under `~/.pi/agent/skills/<name>/SKILL.md` matching the `agentskills.io` specification. Load only `name + description` at session start (progressive disclosure); load full body on demand via a `Skill` tool.

**Architecture:** A new extension `pi-skills/` walks the skills directory, parses YAML frontmatter, and registers one `Skill` tool that takes `{name, args?}`. On invocation, it reads the SKILL.md body and returns it. Skills' frontmatter is indexed into a short system message at session start (the "skill map"), keeping the description in cache-stable prefix territory.

**Tech Stack:** TypeScript, vitest, Node `fs/promises`, no YAML library (the frontmatter is simple enough for a regex parser; ~30 LOC).

---

## File map

| File | Action | Responsibility |
|---|---|---|
| `pi-skills/index.ts` | Create | Extension entry. Registers `Skill` tool and injects skill map into context. |
| `pi-skills/discover.ts` | Create | `discoverSkills(root)` returns frontmatter + body path for each SKILL.md. |
| `pi-skills/discover.test.ts` | Create | Unit tests with a tmpdir of fake skills. |
| `pi-skills/frontmatter.ts` | Create | Minimal YAML frontmatter parser (just `name`, `description`, `model`). |
| `pi-skills/frontmatter.test.ts` | Create | Unit tests. |
| `pi-skills/README.md` | Create | Docs. |
| `package.json` | Modify | Add `"./pi-skills/index.ts"`. |
| `evals/fixtures/skill-progressive-disclosure.test.ts` | Create | Regression. |

---

## Task 9.1: Frontmatter parser

**Files:**
- Create: `pi-skills/frontmatter.ts`
- Create: `pi-skills/frontmatter.test.ts`

- [ ] **Step 1: Write the failing test**

Create `pi-skills/frontmatter.test.ts`:

```typescript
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
```

- [ ] **Step 2: Run**

Run: `pnpm vitest run pi-skills/frontmatter.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

Create `pi-skills/frontmatter.ts`:

```typescript
export interface SkillMeta {
  name?: string;
  description?: string;
  model?: string;
}

export interface ParseResult {
  meta: SkillMeta;
  body: string;
}

const KNOWN_KEYS = new Set(["name", "description", "model"]);

export function parseFrontmatter(md: string): ParseResult {
  if (!md.startsWith("---\n") && !md.startsWith("---\r\n")) {
    return { meta: {}, body: md };
  }
  const end = md.indexOf("\n---", 4);
  if (end === -1) return { meta: {}, body: md };
  const fm = md.slice(4, end);
  const body = md.slice(end + 4);
  const meta: SkillMeta = {};
  const lines = fm.split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const kv = line.match(/^([a-zA-Z][\w-]*):\s*(.*)$/);
    if (!kv) { i++; continue; }
    const key = kv[1];
    let value = kv[2];
    if (value === "|" || value === ">") {
      // block scalar
      const collected: string[] = [];
      i++;
      while (i < lines.length && /^\s+/.test(lines[i])) {
        collected.push(lines[i].replace(/^\s+/, ""));
        i++;
      }
      value = collected.join(value === ">" ? " " : "\n");
    } else {
      i++;
    }
    if (KNOWN_KEYS.has(key)) {
      (meta as Record<string, string>)[key] = value.trim();
    }
  }
  return { meta, body };
}
```

- [ ] **Step 4: Run**

Run: `pnpm vitest run pi-skills/frontmatter.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add pi-skills/frontmatter.ts pi-skills/frontmatter.test.ts
git commit -m "feat(skills): minimal YAML frontmatter parser"
```

---

## Task 9.2: Discovery

**Files:**
- Create: `pi-skills/discover.ts`
- Create: `pi-skills/discover.test.ts`

- [ ] **Step 1: Write the failing test**

Create `pi-skills/discover.test.ts`:

```typescript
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
```

- [ ] **Step 2: Run**

Run: `pnpm vitest run pi-skills/discover.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

Create `pi-skills/discover.ts`:

```typescript
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { parseFrontmatter } from "./frontmatter";

export interface DiscoveredSkill {
  name: string;
  description: string;
  path: string;
  model?: string;
}

export async function discoverSkills(root: string): Promise<DiscoveredSkill[]> {
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch {
    return [];
  }
  const result: DiscoveredSkill[] = [];
  for (const entry of entries) {
    const skillFile = join(root, entry, "SKILL.md");
    try {
      const st = await stat(skillFile);
      if (!st.isFile()) continue;
    } catch {
      continue;
    }
    let md: string;
    try {
      md = await readFile(skillFile, "utf8");
    } catch {
      continue;
    }
    const { meta } = parseFrontmatter(md);
    if (!meta.name || !meta.description) continue;
    result.push({
      name: meta.name,
      description: meta.description,
      path: skillFile,
      model: meta.model,
    });
  }
  return result;
}
```

- [ ] **Step 4: Run**

Run: `pnpm vitest run pi-skills/discover.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add pi-skills/discover.ts pi-skills/discover.test.ts
git commit -m "feat(skills): discoverSkills walks ~/.pi/agent/skills/"
```

---

## Task 9.3: Extension entry — `Skill` tool + index injection

**Files:**
- Create: `pi-skills/index.ts`

- [ ] **Step 1: Implement**

Create `pi-skills/index.ts`:

```typescript
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { discoverSkills, type DiscoveredSkill } from "./discover";

const SKILLS_ROOT = process.env.PI_SKILLS_ROOT ?? join(homedir(), ".pi", "agent", "skills");

let cachedSkills: DiscoveredSkill[] = [];

function formatSkillMap(skills: DiscoveredSkill[]): string {
  if (skills.length === 0) return "(no skills installed)";
  return [
    "Available skills (load with the Skill tool):",
    ...skills.map((s) => `- ${s.name}: ${s.description}`),
  ].join("\n");
}

export default function (pi: ExtensionAPI) {
  pi.on("session_start", async () => {
    cachedSkills = await discoverSkills(SKILLS_ROOT);
    if (cachedSkills.length > 0) {
      const text = formatSkillMap(cachedSkills);
      await pi.sendMessage(
        { customType: "skill-map", content: text, display: false },
        { triggerTurn: false, deliverAs: "nextTurn" },
      );
    }
  });

  pi.registerTool({
    name: "Skill",
    label: "Load skill",
    description: "Load the full body of an installed skill. Use only when the skill's description in the session-start skill-map matches the current task.",
    parameters: Type.Object({
      name: Type.String({ description: "The skill's name (lowercase-with-hyphens)." }),
    }),
    async execute(_id, params) {
      const skill = cachedSkills.find((s) => s.name === params.name);
      if (!skill) {
        return {
          content: [{ type: "text" as const, text: `Unknown skill: ${params.name}. Available: ${cachedSkills.map((s) => s.name).join(", ") || "(none)"}` }],
          details: { found: false },
        };
      }
      const body = await readFile(skill.path, "utf8");
      return {
        content: [{ type: "text" as const, text: body }],
        details: { name: skill.name, path: skill.path },
      };
    },
  });

  pi.registerCommand("skills", {
    description: "List installed skills",
    handler: async (_args, ctx) => {
      const text = formatSkillMap(cachedSkills);
      if (ctx.hasUI) ctx.ui.notify(text, "info");
      else process.stdout.write(text + "\n");
    },
  });
}
```

- [ ] **Step 2: Register**

Edit `package.json`:

```json
"./pi-skills/index.ts"
```

- [ ] **Step 3: Run**

Run: `pnpm test`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add pi-skills/index.ts package.json
git commit -m "feat(skills): Skill tool + skill-map injection at session_start"
```

---

## Task 9.4: README

**Files:**
- Create: `pi-skills/README.md`

- [ ] **Step 1: Write**

Create `pi-skills/README.md`:

```markdown
# pi-skills

Discovers Agent Skills (per `agentskills.io/specification`) installed
under `~/.pi/agent/skills/` and exposes them via progressive disclosure.

## Layout

```
~/.pi/agent/skills/
  my-skill/
    SKILL.md            ← required, with YAML frontmatter
    references/         ← optional supporting files
      detail.md
```

`SKILL.md` frontmatter must include `name` and `description`. Example:

```markdown
---
name: my-skill
description: Use when the user asks to lint a Python file.
---

# my-skill

## When to use
...
```

## Behaviour

- At `session_start`, the extension walks the skills directory and injects
  a non-displayed `skill-map` message listing each skill's
  `name: description`. Total cost: ~1 line per skill.
- The agent calls `Skill({name: "my-skill"})` to load the full body of
  one skill. The body is returned as the tool result.

## Tool

```typescript
Skill({ name: "my-skill" })
```

## Commands

| Command | Effect |
|---|---|
| `/skills` | Print the current skill map |

## Why progressive disclosure

Loading every SKILL.md body at session start would inflate every prompt
by megabytes for a user with many skills. The session-start map gives the
agent enough information to *decide* whether to load a skill, without
paying the body-tokens cost.

## Compatibility with Claude Code skills

Skills with frontmatter matching the `agentskills.io` spec are portable
between Claude Code and pi. Body content is plain Markdown; no Claude-Code-
specific syntax is required.

## Limitations

- No script execution support yet. SKILL.md is plain Markdown.
- References (sub-files under `references/`) are not auto-loaded; the
  skill body must instruct the agent to `Read` them on demand.
- `model` frontmatter is parsed but not yet acted on (pi base may use it
  in a future version).
```

- [ ] **Step 2: Commit**

```bash
git add pi-skills/README.md
git commit -m "docs(skills): README for skill discovery and Skill tool"
```

---

## Task 9.5: Eval fixture — progressive disclosure

**Files:**
- Create: `evals/fixtures/skill-progressive-disclosure.test.ts`

- [ ] **Step 1: Write**

Create `evals/fixtures/skill-progressive-disclosure.test.ts`:

```typescript
import { describe, it, expect } from "vitest";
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

      // Wait for the async handler to flush.
      await new Promise((r) => setTimeout(r, 50));

      const sent = pi._sentMessages.find((m) => m.customType === "skill-map");
      expect(sent).toBeDefined();
      expect(sent.content).toContain("alpha: Use when alphabetising");
      // Body should not be in the skill map.
      expect(sent.content).not.toContain("Long long long body");
    } finally {
      rmSync(root, { recursive: true, force: true });
      delete process.env.PI_SKILLS_ROOT;
    }
  });

  it("Skill tool returns the full body on demand", async () => {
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
```

- [ ] **Step 2: Run**

Run: `pnpm vitest run evals/fixtures/skill-progressive-disclosure.test.ts`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add evals/fixtures/skill-progressive-disclosure.test.ts
git commit -m "test(evals): fixture for skill progressive disclosure"
```

---

## Done condition

- [ ] `pnpm test` passes.
- [ ] Drop a `~/.pi/agent/skills/my-skill/SKILL.md` with valid frontmatter, restart pi: `/skills` lists it.
- [ ] `Skill({name: "my-skill"})` returns the SKILL.md body.
- [ ] Skill map appears only in the non-displayed `skill-map` custom message; not in the active tool list.

## Rollback

```bash
git revert <commits from this plan>
```

Removing `pi-skills` from `package.json` disables discovery without affecting any other extension.

## Follow-ups for a separate plan

- Auto-load `references/<x>.md` files when the body says "Read references/X.md".
- Skill governance: signature verification, permission manifest, audit log.
- Skill search across thousands of skills (deferred-load matching the user's first question).
