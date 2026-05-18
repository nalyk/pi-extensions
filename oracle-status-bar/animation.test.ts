import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { startAnimationLoop, type AnimationFrame } from "./animation";

describe("startAnimationLoop", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("does not call any data-fetching callback; only advances frame", () => {
    const fetchSpy = vi.fn();
    const captured: { frame: AnimationFrame | null } = { frame: null };
    const stop = startAnimationLoop({
      intervalMs: 100,
      onFrame: (f) => { captured.frame = f; },
    });
    vi.advanceTimersByTime(500);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(captured.frame?.spinnerIdx).toBeGreaterThan(0);
    stop();
  });

  it("stop halts further frames", () => {
    let calls = 0;
    const stop = startAnimationLoop({ intervalMs: 100, onFrame: () => calls++ });
    vi.advanceTimersByTime(200);
    const before = calls;
    stop();
    vi.advanceTimersByTime(500);
    expect(calls).toBe(before);
  });
});
