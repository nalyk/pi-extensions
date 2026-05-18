import { describe, it, expect } from "vitest";
import { AntiSpin } from "./anti-spin";

describe("AntiSpin", () => {
  it("does not pause when meaningful progress is recorded", () => {
    const a = new AntiSpin({ staleLimit: 3 });
    a.record({ kind: "task_created", taskId: "t1" });
    a.record({ kind: "task_completed", taskId: "t1" });
    expect(a.shouldPause()).toBe(false);
  });

  it("pauses after N consecutive stale writes", () => {
    const a = new AntiSpin({ staleLimit: 3 });
    a.record({ kind: "evidence_note", taskId: "t1" });
    a.record({ kind: "evidence_note", taskId: "t1" });
    a.record({ kind: "evidence_note", taskId: "t1" });
    expect(a.shouldPause()).toBe(true);
  });

  it("clears stale counter when meaningful progress lands", () => {
    const a = new AntiSpin({ staleLimit: 2 });
    a.record({ kind: "evidence_note", taskId: "t1" });
    a.record({ kind: "task_completed", taskId: "t1" });
    a.record({ kind: "evidence_note", taskId: "t1" });
    expect(a.shouldPause()).toBe(false);
  });

  it("counts tool errors as stale", () => {
    const a = new AntiSpin({ staleLimit: 2 });
    a.record({ kind: "tool_error", reason: "x" });
    a.record({ kind: "tool_error", reason: "x" });
    expect(a.shouldPause()).toBe(true);
  });
});
