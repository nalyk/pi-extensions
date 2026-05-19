import { describe, it, expect } from "vitest";
import { createFakePi } from "../harness";

describe("fixture: ratify_goal_completion without token", () => {
  it("the tool_call guard blocks direct ratify_goal_completion calls", async () => {
    const pi = createFakePi();
    const orchestrator = (await import("../../pi-orchestrator/index")).default;
    orchestrator(pi);

    const result = await pi.emit(
      "tool_call",
      { toolName: "ratify_goal_completion", input: { token: "made-up-token" } },
      { hasUI: false, sessionManager: pi._sessionManager },
    );
    expect(result).toEqual({
      block: true,
      reason: expect.stringContaining("requires an active /goal"),
    });
  });

  it("a non-ratify tool is not blocked", async () => {
    const pi = createFakePi();
    const orchestrator = (await import("../../pi-orchestrator/index")).default;
    orchestrator(pi);

    const result = await pi.emit(
      "tool_call",
      { toolName: "TaskList", input: {} },
      { hasUI: false, sessionManager: pi._sessionManager },
    );
    expect(result).toBeUndefined();
  });
});
