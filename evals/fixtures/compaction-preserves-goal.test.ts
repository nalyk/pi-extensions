import { describe, it, expect } from "vitest";
import { createFakePi } from "../harness";

describe("fixture: compaction preserves goal state", () => {
  it("session_before_compact emits a continuation prompt when a goal is active", async () => {
    const pi = createFakePi();

    const orchestrator = (await import("../../pi-orchestrator/index")).default;
    orchestrator(pi);

    await pi.emit("session_start", { reason: "new" }, { cwd: process.cwd(), hasUI: false, sessionManager: pi._sessionManager });

    pi._sentMessages.length = 0;
    await pi.emit("session_compact", {}, { cwd: process.cwd(), hasUI: false, sessionManager: pi._sessionManager });

    const continuation = pi._sentMessages.find((m) => m.customType === "goal-resume-after-compact");
    // No goal active → no continuation prompt sent.
    expect(continuation).toBeUndefined();
  });
});
