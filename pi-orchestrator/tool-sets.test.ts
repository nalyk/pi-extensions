import { describe, it, expect } from "vitest";
import { activeToolsFor, ALL_ORCHESTRATOR_TOOLS } from "./tool-sets";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

describe("activeToolsFor", () => {
  it("idle mode exposes only probe + entry tools", () => {
    const set = activeToolsFor("idle");
    expect(set).toContain("get_goal");
    expect(set).toContain("TaskList");
    expect(set).toContain("TaskGet");
    expect(set).toContain("create_goal_draft");
    expect(set).not.toContain("ProcessTaskStart");
    expect(set).not.toContain("TaskUpdate");
  });

  it("goal_active mode exposes execution tools", () => {
    const set = activeToolsFor("goal_active");
    expect(set).toContain("TaskCreate");
    expect(set).toContain("ProcessTaskStart");
    expect(set).toContain("TaskEvidenceAdd");
    expect(set).toContain("ratify_goal_completion");
  });

  it("idle ⊂ goal_active", () => {
    const idle = new Set(activeToolsFor("idle"));
    const goal = new Set(activeToolsFor("goal_active"));
    for (const t of idle) expect(goal.has(t)).toBe(true);
  });

  it("every tool in ALL_ORCHESTRATOR_TOOLS is actually registered in index.ts", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const indexSrc = readFileSync(join(here, "index.ts"), "utf8");
    const registered = new Set<string>();
    const re = /pi\.registerTool\(\{[^}]*?name:\s*"([^"]+)"/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(indexSrc)) !== null) {
      registered.add(m[1]);
    }
    for (const name of ALL_ORCHESTRATOR_TOOLS) {
      expect(registered, `tool-sets references "${name}" but index.ts does not register it`).toContain(name);
    }
  });
});
