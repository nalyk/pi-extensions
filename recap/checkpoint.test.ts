import { describe, it, expect } from "vitest";
import { SessionCheckpoint, parseCheckpoint, formatCheckpoint } from "./checkpoint";

describe("parseCheckpoint", () => {
  it("parses well-formed JSON", () => {
    const ok: SessionCheckpoint = {
      version: 1,
      cwd: "/home/u/proj",
      gitBranch: "main",
      goal: "Refactor auth",
      planSteps: ["read auth.ts", "extract middleware"],
      unresolvedToolCalls: [],
      openFiles: ["auth.ts"],
      lastDecision: "use middleware pattern",
      blockers: [],
      nextStep: "implement middleware",
      confidence: 0.7,
    };
    const text = JSON.stringify(ok);
    const parsed = parseCheckpoint(text);
    expect(parsed).toEqual(ok);
  });

  it("clamps confidence to [0,1]", () => {
    const p = parseCheckpoint(JSON.stringify({ version: 1, cwd: "/x", confidence: 5 }));
    expect(p?.confidence).toBe(1);
  });

  it("returns null on unknown version", () => {
    expect(parseCheckpoint(JSON.stringify({ version: 99, cwd: "/x" }))).toBeNull();
  });

  it("returns null on parse error", () => {
    expect(parseCheckpoint("not json")).toBeNull();
  });
});

describe("formatCheckpoint", () => {
  it("renders a stable Markdown briefing", () => {
    const c: SessionCheckpoint = {
      version: 1,
      cwd: "/proj",
      gitBranch: "main",
      goal: "g",
      planSteps: ["a"],
      unresolvedToolCalls: [],
      openFiles: [],
      lastDecision: "",
      blockers: [],
      nextStep: "n",
      confidence: 0.5,
    };
    const md = formatCheckpoint(c);
    expect(md).toContain("**Goal:** g");
    expect(md).toContain("**Next step:** n");
  });
});
