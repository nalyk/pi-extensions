import { describe, it, expect } from "vitest";
import { projectMonthly, projectionGate, MIN_ELAPSED_MS, MIN_TURNS } from "./projection";

describe("projectionGate", () => {
  it("returns 'insufficient_data' before MIN_TURNS turns", () => {
    expect(projectionGate({ turnCount: 1, elapsedMs: 60 * 60_000 })).toBe("insufficient_data");
  });
  it("returns 'too_short' before MIN_ELAPSED_MS", () => {
    expect(projectionGate({ turnCount: MIN_TURNS, elapsedMs: 1000 })).toBe("too_short");
  });
  it("returns 'ok' when both gates pass", () => {
    expect(projectionGate({ turnCount: MIN_TURNS, elapsedMs: MIN_ELAPSED_MS })).toBe("ok");
  });
});

describe("projectMonthly", () => {
  it("returns null when gates fail", () => {
    expect(projectMonthly({ turnCount: 0, elapsedMs: 0, totalCostUsd: 0 })).toBeNull();
  });
  it("uses 30-day month and elapsed window once gates pass", () => {
    const elapsed = 60 * 60_000;
    const result = projectMonthly({ turnCount: 5, elapsedMs: elapsed, totalCostUsd: 1 });
    expect(result).toBeCloseTo((1 / elapsed) * 30 * 24 * 60 * 60_000);
  });
});
