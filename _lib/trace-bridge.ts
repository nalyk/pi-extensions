import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";
import { Trace } from "./trace";

const SHARED = Symbol.for("pi-extensions.shared-trace");
interface TraceHost {
  [SHARED]?: Trace;
}

function computeToolsHash(toolNames: string[]): string {
  const sorted = [...toolNames].sort();
  const h = createHash("sha1");
  for (const n of sorted) h.update(n + "\n");
  return "sha1:" + h.digest("hex").slice(0, 12);
}

export function getSharedTrace(pi: ExtensionAPI): Trace {
  const host = pi as unknown as TraceHost;
  if (!host[SHARED]) {
    host[SHARED] = new Trace({ capacity: 2048 });
    attachBridge(pi, host[SHARED]);
  }
  return host[SHARED]!;
}

function attachBridge(pi: ExtensionAPI, trace: Trace): void {
  const turnStarts = new Map<number, number>();
  const toolStarts = new Map<string, number>();
  let toolsHash: string | undefined;

  pi.on("session_start", () => {
    try {
      toolsHash = computeToolsHash(pi.getActiveTools());
    } catch {
      toolsHash = undefined;
    }
  });

  pi.on("turn_start", async (event) => {
    turnStarts.set(event.turnIndex, Date.now());
    trace.record({ type: "turn_start", ts: Date.now(), turnIndex: event.turnIndex });
  });

  pi.on("turn_end", async (event) => {
    const start = turnStarts.get(event.turnIndex) ?? Date.now();
    turnStarts.delete(event.turnIndex);
    const msg = event.message;
    if (msg?.role === "assistant" && msg.usage) {
      trace.record({
        type: "turn_end",
        ts: Date.now(),
        turnIndex: event.turnIndex,
        durationMs: Date.now() - start,
        usage: msg.usage,
        toolsHash,
      });
    }
  });

  pi.on("tool_execution_start", async (event) => {
    toolStarts.set(event.toolCallId, Date.now());
    trace.record({ type: "tool_start", ts: Date.now(), toolCallId: event.toolCallId, toolName: event.toolName });
  });

  pi.on("tool_execution_end", async (event) => {
    const start = toolStarts.get(event.toolCallId) ?? Date.now();
    toolStarts.delete(event.toolCallId);
    trace.record({
      type: "tool_end",
      ts: Date.now(),
      toolCallId: event.toolCallId,
      toolName: event.toolName,
      isError: !!event.isError,
      durationMs: Date.now() - start,
    });
  });

  pi.on("session_compact", async (event) => {
    trace.record({
      type: "compaction",
      ts: Date.now(),
      tokensBefore: event.compactionEntry?.tokensBefore ?? 0,
    });
  });
}
