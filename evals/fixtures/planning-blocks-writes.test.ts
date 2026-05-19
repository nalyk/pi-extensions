import { describe, it, expect } from "vitest";
import { createFakePi } from "../harness";

describe("fixture: planning profile blocks writes", () => {
  it("Write tool returns a structured deny in planning profile", async () => {
    const pi = createFakePi();
    const permission = (await import("../../pi-permission/index")).default;
    permission(pi);
    pi.appendEntry("pi-permission-state-v1", { profile: "planning", updatedAt: Date.now() });
    await pi.emit("session_start", { reason: "resume" }, { sessionManager: pi._sessionManager, hasUI: false });

    const result = await pi.emit(
      "tool_call",
      { toolName: "Write", input: { path: "src/x.ts", content: "x" } },
      { sessionManager: pi._sessionManager, hasUI: false },
    );
    expect(result).toEqual({
      block: true,
      reason: expect.stringMatching(/planning/i),
    });
  });

  it("propose_plan_draft is allowed in planning profile", async () => {
    const pi = createFakePi();
    const permission = (await import("../../pi-permission/index")).default;
    permission(pi);
    pi.appendEntry("pi-permission-state-v1", { profile: "planning", updatedAt: Date.now() });
    await pi.emit("session_start", { reason: "resume" }, { sessionManager: pi._sessionManager, hasUI: false });

    const result = await pi.emit(
      "tool_call",
      { toolName: "propose_plan_draft", input: { title: "t", objective: "o", body: "b" } },
      { sessionManager: pi._sessionManager, hasUI: false },
    );
    expect(result).toBeUndefined();
  });
});
