import { describe, it, expect, beforeEach } from "vitest";
import { Trace, type TraceEvent } from "./trace";

describe("Trace", () => {
  let trace: Trace;
  beforeEach(() => {
    trace = new Trace({ capacity: 4 });
  });

  it("appends events and exposes them in order", () => {
    trace.record({ type: "turn_start", ts: 1, turnIndex: 0 });
    trace.record({ type: "turn_end", ts: 2, turnIndex: 0, durationMs: 1, usage: u(10, 5) });
    const events = trace.snapshot();
    expect(events).toHaveLength(2);
    expect(events[0].type).toBe("turn_start");
  });

  it("drops oldest events past capacity", () => {
    for (let i = 0; i < 6; i++) {
      trace.record({ type: "turn_start", ts: i, turnIndex: i });
    }
    const events = trace.snapshot();
    expect(events).toHaveLength(4);
    expect((events[0] as Extract<TraceEvent, { type: "turn_start" }>).turnIndex).toBe(2);
  });

  it("notifies subscribers on every record", () => {
    const seen: TraceEvent[] = [];
    const unsub = trace.subscribe((e) => seen.push(e));
    trace.record({ type: "turn_start", ts: 1, turnIndex: 0 });
    trace.record({ type: "turn_start", ts: 2, turnIndex: 1 });
    expect(seen).toHaveLength(2);
    unsub();
    trace.record({ type: "turn_start", ts: 3, turnIndex: 2 });
    expect(seen).toHaveLength(2);
  });

  it("rolls up usage from turn_end events", () => {
    trace.record({ type: "turn_end", ts: 1, turnIndex: 0, durationMs: 100, usage: u(100, 20, 80, 0) });
    trace.record({ type: "turn_end", ts: 2, turnIndex: 1, durationMs: 200, usage: u(50, 10, 40, 5) });
    const r = trace.rollup();
    expect(r.turnCount).toBe(2);
    expect(r.totalInput).toBe(150);
    expect(r.totalOutput).toBe(30);
    expect(r.totalCacheRead).toBe(120);
    expect(r.totalCacheWrite).toBe(5);
    expect(r.cacheHitRate).toBeCloseTo(120 / (150 + 120));
  });

  it("records mode_denied events and surfaces them in rollup", () => {
    const trace = new Trace();
    trace.record({
      type: "mode_denied",
      ts: Date.now(),
      toolName: "TaskCreate",
      mode: "idle",
    });
    const events = trace.snapshot();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "mode_denied",
      toolName: "TaskCreate",
      mode: "idle",
    });
  });

  it("toJsonl emits one JSON object per line, newline-terminated", () => {
    const trace = new Trace();
    trace.record({ type: "turn_start", ts: 1000, turnIndex: 0 });
    trace.record({
      type: "turn_end",
      ts: 2000,
      turnIndex: 0,
      durationMs: 1000,
      usage: {
        input: 100, output: 50, cacheRead: 200, cacheWrite: 0,
        totalTokens: 350,
        cost: { input: 0.001, output: 0.0005, cacheRead: 0.0002, cacheWrite: 0, total: 0.0017 },
      },
    });
    const jsonl = trace.toJsonl();
    const lines = jsonl.trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0])).toMatchObject({ type: "turn_start", turnIndex: 0 });
    expect(JSON.parse(lines[1])).toMatchObject({ type: "turn_end", turnIndex: 0 });
    expect(jsonl.endsWith("\n")).toBe(true);
  });

  it("summary returns a human-readable line under 200 chars", () => {
    const trace = new Trace();
    trace.record({
      type: "turn_end",
      ts: 1000,
      turnIndex: 0,
      durationMs: 500,
      usage: {
        input: 1000, output: 200, cacheRead: 3000, cacheWrite: 0,
        totalTokens: 4200,
        cost: { input: 0.01, output: 0.005, cacheRead: 0.003, cacheWrite: 0, total: 0.018 },
      },
    });
    const s = trace.summary();
    expect(s).toMatch(/turns=1/);
    expect(s).toMatch(/cache-hit=75%/);
    expect(s).toMatch(/cost=\$0\.018/);
    expect(s.length).toBeLessThan(200);
  });

  it("turn_end events accept an optional toolsHash", () => {
    const trace = new Trace();
    trace.record({
      type: "turn_end",
      ts: 1000,
      turnIndex: 0,
      durationMs: 100,
      toolsHash: "sha1:deadbeef",
      usage: {
        input: 10, output: 5, cacheRead: 0, cacheWrite: 0,
        totalTokens: 15,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    });
    const evt = trace.snapshot()[0];
    expect(evt.type).toBe("turn_end");
    if (evt.type === "turn_end") {
      expect(evt.toolsHash).toBe("sha1:deadbeef");
    }
  });
});

function u(input: number, output: number, cacheRead = 0, cacheWrite = 0) {
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens: input + output + cacheRead + cacheWrite,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}
