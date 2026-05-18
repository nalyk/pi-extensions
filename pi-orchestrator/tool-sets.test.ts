import { describe, it, expect } from "vitest";
import { activeToolsFor } from "./tool-sets";

describe("activeToolsFor", () => {
  it("idle mode exposes only probe tools", () => {
    const set = activeToolsFor("idle");
    expect(set).toContain("get_goal");
    expect(set).toContain("TaskList");
    expect(set).not.toContain("ProcessTaskStart");
    expect(set).not.toContain("create_goal");
  });

  it("planning mode adds plan-only tools", () => {
    const set = activeToolsFor("planning");
    expect(set).toContain("get_goal");
    expect(set).toContain("create_goal_draft");
    expect(set).not.toContain("ProcessTaskStart");
  });

  it("goal_active mode exposes execution tools", () => {
    const set = activeToolsFor("goal_active");
    expect(set).toContain("TaskCreate");
    expect(set).toContain("ProcessTaskStart");
    expect(set).toContain("TaskEvidenceAdd");
  });

  it("modes are disjoint enough that idle ⊂ planning ⊂ goal_active", () => {
    const idle = new Set(activeToolsFor("idle"));
    const planning = new Set(activeToolsFor("planning"));
    const goal = new Set(activeToolsFor("goal_active"));
    for (const t of idle) expect(planning.has(t)).toBe(true);
    for (const t of planning) expect(goal.has(t)).toBe(true);
  });
});
