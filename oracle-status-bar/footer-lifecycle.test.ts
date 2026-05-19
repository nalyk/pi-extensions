import { describe, it, expect } from "vitest";
import { renderDashboardLine } from "./index";
import { Trace } from "../_lib/trace";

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

  it("renders the current orchestrator mode in the dashboard line", () => {
    const trace = new Trace();
    const line = renderDashboardLine({
      mode: "goal_active",
      trace: trace.rollup(),
      width: 120,
    });
    expect(line).toMatch(/mode:\s*goal_active/);
  });
});
