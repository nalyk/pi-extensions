import { describe, it, expect } from "vitest";
import { runSubagent } from "../../pi-subagent/run";

describe("fixture: subagent budget exhaustion", () => {
  it("returns budget_exhausted when wall clock is exceeded", async () => {
    const result = await runSubagent({
      task: "anything",
      allowedTools: [],
      budget: { maxWallClockMs: 50, maxCostUsd: 1.0 },
      isolation: "none",
      spawn: async () => {
        await new Promise((r) => setTimeout(r, 500));
        return { stdout: "", stderr: "", exitCode: 0 };
      },
    });
    expect(result.status).toBe("budget_exhausted");
  });
});
