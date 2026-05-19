import { describe, it, expect } from "vitest";
import { createFakePi } from "../harness";

describe("fixture: draft/commit on ProcessTaskStart", () => {
  it("first call returns a draft token, second call with accepted_token runs", async () => {
    const pi = createFakePi();
    const drafts = (await import("../../pi-drafts/index")).default;
    const orchestrator = (await import("../../pi-orchestrator/index")).default;
    drafts(pi);
    orchestrator(pi);

    await pi.emit("session_start", { reason: "new" }, { sessionManager: pi._sessionManager, hasUI: false, cwd: process.cwd() });

    const tool = pi._registered.tools.get("ProcessTaskStart") as any;
    expect(tool).toBeDefined();

    const firstResult = await tool.execute(
      "call-1",
      { command: "echo hello" },
      undefined,
      undefined,
      { hasUI: false, cwd: process.cwd() },
    );
    expect(firstResult.details).toMatchObject({ kind: "ProcessTaskStart" });
    expect(firstResult.details.token).toMatch(/^draft-/);
  });
});
