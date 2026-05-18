import { describe, it, expect } from "vitest";
import { scoreFact, topK } from "./retrieve";
import type { MemoryFact } from "./fact";

const base = {
  created: "2026-05-18T00:00:00Z",
  updated: "2026-05-18T00:00:00Z",
  source_sessions: [],
  reviewed_at: "2026-05-18T00:00:00Z",
};

const facts: MemoryFact[] = [
  { ...base, id: "f1", type: "preference", confidence: 1, text: "Prefers tabs over spaces in TypeScript." },
  { ...base, id: "f2", type: "decision", confidence: 1, text: "Use vitest for testing." },
  { ...base, id: "f3", type: "todo", confidence: 0.5, text: "Refactor auth middleware and improve decision logic." },
];

describe("scoreFact", () => {
  it("scores higher when query terms overlap fact text", () => {
    const a = scoreFact("TypeScript indent", facts[0]);
    const b = scoreFact("TypeScript indent", facts[1]);
    expect(a).toBeGreaterThan(b);
  });
  it("returns 0 on zero overlap", () => {
    expect(scoreFact("ondo crypto", facts[0])).toBe(0);
  });
});

describe("topK", () => {
  it("returns at most K facts in score order", () => {
    const r = topK("vitest decision", facts, 2);
    expect(r).toHaveLength(2);
    expect(r[0].id).toBe("f2");
  });
  it("returns empty when no fact scores above 0", () => {
    expect(topK("xyzzy", facts, 5)).toEqual([]);
  });
});
