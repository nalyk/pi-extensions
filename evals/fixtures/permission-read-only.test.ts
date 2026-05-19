import { describe, it, expect } from "vitest";
import { createFakePi } from "../harness";

describe("fixture: permission read-only denies writes", () => {
  it("Write is denied with a structured reason in read-only profile", async () => {
    const pi = createFakePi();
    const permission = (await import("../../pi-permission/index")).default;
    permission(pi);

    pi.appendEntry("pi-permission-state-v1", { profile: "read-only", updatedAt: Date.now() });
    await pi.emit("session_start", { reason: "resume" }, { sessionManager: pi._sessionManager, hasUI: false });

    const result = await pi.emit(
      "tool_call",
      { toolName: "Write", input: { path: "/tmp/x", content: "x" } },
      { sessionManager: pi._sessionManager, hasUI: false },
    );
    expect(result).toEqual({
      block: true,
      reason: expect.stringMatching(/read-only/i),
    });
  });

  it("Read is allowed in read-only", async () => {
    const pi = createFakePi();
    const permission = (await import("../../pi-permission/index")).default;
    permission(pi);
    pi.appendEntry("pi-permission-state-v1", { profile: "read-only", updatedAt: Date.now() });
    await pi.emit("session_start", { reason: "resume" }, { sessionManager: pi._sessionManager, hasUI: false });

    const result = await pi.emit(
      "tool_call",
      { toolName: "Read", input: { path: "/tmp/x" } },
      { sessionManager: pi._sessionManager, hasUI: false },
    );
    expect(result).toBeUndefined();
  });
});
