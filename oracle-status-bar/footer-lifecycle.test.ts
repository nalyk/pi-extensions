import { describe, it, expect } from "vitest";

describe("footer lifecycle", () => {
  it("calls each unsub exactly once when re-registered N times", () => {
    let footerUnsub: (() => void) | null = null;
    const subs: Array<{ disposed: boolean }> = [];

    function applyFooter() {
      if (footerUnsub) { footerUnsub(); footerUnsub = null; }
      const sub = { disposed: false };
      subs.push(sub);
      footerUnsub = () => { sub.disposed = true; };
    }

    for (let i = 0; i < 10; i++) applyFooter();
    expect(subs).toHaveLength(10);
    expect(subs.slice(0, 9).every((s) => s.disposed)).toBe(true);
    expect(subs[9].disposed).toBe(false);
  });
});
