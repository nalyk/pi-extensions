import { describe, it, expect, beforeEach } from "vitest";
import {
  currentMode,
  setMode,
  isToolAllowedIn,
  IDLE_ONLY,
  GOAL_ACTIVE_ONLY,
  evaluateToolCall,
} from "./mode-guard";

describe("mode-guard", () => {
  beforeEach(() => setMode("idle"));

  it("starts in idle", () => {
    expect(currentMode()).toBe("idle");
  });

  it("transitions to goal_active", () => {
    setMode("goal_active");
    expect(currentMode()).toBe("goal_active");
  });

  it("allows IDLE_ONLY tools in idle mode", () => {
    for (const t of IDLE_ONLY) {
      expect(isToolAllowedIn(t, "idle")).toBe(true);
    }
  });

  it("denies GOAL_ACTIVE_ONLY tools in idle mode", () => {
    for (const t of GOAL_ACTIVE_ONLY) {
      expect(isToolAllowedIn(t, "idle")).toBe(false);
    }
  });

  it("allows GOAL_ACTIVE_ONLY tools in goal_active mode", () => {
    for (const t of GOAL_ACTIVE_ONLY) {
      expect(isToolAllowedIn(t, "goal_active")).toBe(true);
    }
  });

  it("allows IDLE_ONLY tools in goal_active mode (idle tools always allowed)", () => {
    for (const t of IDLE_ONLY) {
      expect(isToolAllowedIn(t, "goal_active")).toBe(true);
    }
  });

  it("returns true for unknown tool names (not our concern)", () => {
    expect(isToolAllowedIn("Read", "idle")).toBe(true);
    expect(isToolAllowedIn("Bash", "goal_active")).toBe(true);
  });
});

describe("evaluateToolCall", () => {
  beforeEach(() => setMode("idle"));

  it("allows TaskList in idle", () => {
    expect(evaluateToolCall("TaskList")).toBeUndefined();
  });

  it("blocks TaskCreate in idle with a structured reason", () => {
    const r = evaluateToolCall("TaskCreate");
    expect(r).toEqual({
      block: true,
      reason: expect.stringContaining("requires an active /goal"),
    });
  });

  it("allows TaskCreate in goal_active", () => {
    setMode("goal_active");
    expect(evaluateToolCall("TaskCreate")).toBeUndefined();
  });

  it("ignores foreign tools", () => {
    expect(evaluateToolCall("Bash")).toBeUndefined();
  });
});
