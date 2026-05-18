import { describe, it, expect } from "vitest";
import { computeCost, cacheHitRate } from "./cost";

const rates = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };

describe("computeCost", () => {
  it("returns 0 when no usage", () => {
    expect(computeCost({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, rates)).toBe(0);
  });

  it("applies per-million rates to each bucket independently", () => {
    const u = { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 };
    expect(computeCost(u, rates)).toBeCloseTo(3);
  });

  it("does not double-count cached reads as input", () => {
    const u = { input: 1_000_000, output: 0, cacheRead: 1_000_000, cacheWrite: 0 };
    expect(computeCost(u, rates)).toBeCloseTo(3 + 0.3);
  });
});

describe("cacheHitRate", () => {
  it("is 0 when no input or reads", () => {
    expect(cacheHitRate({ input: 0, cacheRead: 0 })).toBe(0);
  });
  it("is reads / (input + reads)", () => {
    expect(cacheHitRate({ input: 100, cacheRead: 300 })).toBeCloseTo(0.75);
  });
});
