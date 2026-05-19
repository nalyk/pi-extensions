import { describe, it, expect } from "vitest";
import { runSubagent, type SubagentSpawn } from "./run";

function fakeSpawn(stdout: string, exitCode = 0, delayMs = 5): SubagentSpawn {
  return (cmd, args, opts) => {
    return new Promise((resolve) => {
      setTimeout(() => {
        resolve({ stdout, stderr: "", exitCode });
      }, delayMs);
    });
  };
}

describe("runSubagent", () => {
  it("returns a structured summary on success", async () => {
    const jsonl = JSON.stringify({ type: "assistant_message", text: "All four files were read." });
    const r = await runSubagent({
      task: "Read four files and summarise",
      allowedTools: ["Read"],
      budget: { maxWallClockMs: 10_000, maxCostUsd: 1.0 },
      isolation: "none",
      spawn: fakeSpawn(jsonl),
    });
    expect(r.status).toBe("ok");
    expect(r.summary).toBe("All four files were read.");
    expect(r.usage).toBeDefined();
  });

  it("returns budget_exhausted when wall clock is reached", async () => {
    const r = await runSubagent({
      task: "Anything",
      allowedTools: ["Read"],
      budget: { maxWallClockMs: 50, maxCostUsd: 1.0 },
      isolation: "none",
      spawn: fakeSpawn("", 0, 200),
    });
    expect(r.status).toBe("budget_exhausted");
  });

  it("returns failed on non-zero exit", async () => {
    const r = await runSubagent({
      task: "x",
      allowedTools: ["Read"],
      budget: { maxWallClockMs: 5_000, maxCostUsd: 1.0 },
      isolation: "none",
      spawn: fakeSpawn("", 1),
    });
    expect(r.status).toBe("failed");
  });
});
