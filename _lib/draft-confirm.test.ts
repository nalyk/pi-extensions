import { describe, it, expect, vi } from "vitest";
import { createDraftRegistry } from "./draft-confirm";

describe("draft registry", () => {
  it("creates a draft with a one-time token", () => {
    const r = createDraftRegistry();
    const token = r.propose({ kind: "complete-goal", payload: { goalId: "g1" } });
    expect(token).toMatch(/^draft-/);
    const draft = r.peek(token);
    expect(draft?.kind).toBe("complete-goal");
  });

  it("ratify returns the payload exactly once", () => {
    const r = createDraftRegistry();
    const token = r.propose({ kind: "delete-task", payload: { id: "t1" } });
    expect(r.ratify(token)?.payload).toEqual({ id: "t1" });
    expect(r.ratify(token)).toBeNull();
  });

  it("reject removes the draft", () => {
    const r = createDraftRegistry();
    const token = r.propose({ kind: "x", payload: 1 });
    r.reject(token);
    expect(r.ratify(token)).toBeNull();
  });

  it("expires drafts after the configured ttl", async () => {
    vi.useFakeTimers();
    const r = createDraftRegistry({ ttlMs: 100 });
    const token = r.propose({ kind: "x", payload: 1 });
    vi.advanceTimersByTime(200);
    expect(r.ratify(token)).toBeNull();
    vi.useRealTimers();
  });
});
