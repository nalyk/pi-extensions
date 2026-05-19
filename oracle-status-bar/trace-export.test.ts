import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Trace } from "../_lib/trace";
import { writeTraceExport } from "./index";

describe("writeTraceExport", () => {
  it("writes JSONL events to the given path", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-trace-"));
    const file = join(dir, "trace.jsonl");
    const trace = new Trace();
    trace.record({
      type: "turn_end",
      ts: 1,
      turnIndex: 0,
      durationMs: 1,
      usage: {
        input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    });
    await writeTraceExport(trace, file);
    const contents = readFileSync(file, "utf8");
    expect(contents).toContain('"type":"turn_end"');
    rmSync(dir, { recursive: true, force: true });
  });

  it("returns the resolved path and event count", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-trace-"));
    const file = join(dir, "trace.jsonl");
    const trace = new Trace();
    trace.record({ type: "turn_start", ts: 1, turnIndex: 0 });
    const r = await writeTraceExport(trace, file);
    expect(r).toEqual({ path: file, events: 1 });
    rmSync(dir, { recursive: true, force: true });
  });
});
