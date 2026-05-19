export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
}

export type TraceEvent =
  | { type: "turn_start"; ts: number; turnIndex: number }
  | {
      type: "turn_end";
      ts: number;
      turnIndex: number;
      durationMs: number;
      usage: Usage;
      toolsHash?: string;
    }
  | { type: "tool_start"; ts: number; toolCallId: string; toolName: string }
  | { type: "tool_end"; ts: number; toolCallId: string; toolName: string; isError: boolean; durationMs: number }
  | { type: "compaction"; ts: number; tokensBefore: number }
  | { type: "approval_pause"; ts: number; reason: string }
  | { type: "mode_denied"; ts: number; toolName: string; mode: "idle" | "goal_active" };

export interface TraceRollup {
  turnCount: number;
  totalInput: number;
  totalOutput: number;
  totalCacheRead: number;
  totalCacheWrite: number;
  totalCostUsd: number;
  cacheHitRate: number;
  toolCallCount: number;
  toolErrorCount: number;
  lastTurnEndTs: number | null;
  modeDeniedCount: number;
}

export interface TraceOptions {
  capacity?: number;
}

export class Trace {
  private buf: TraceEvent[] = [];
  private capacity: number;
  private subs = new Set<(e: TraceEvent) => void>();

  constructor(opts: TraceOptions = {}) {
    this.capacity = opts.capacity ?? 1024;
  }

  record(event: TraceEvent): void {
    this.buf.push(event);
    if (this.buf.length > this.capacity) this.buf.shift();
    for (const s of this.subs) s(event);
  }

  snapshot(): readonly TraceEvent[] {
    return this.buf.slice();
  }

  subscribe(fn: (e: TraceEvent) => void): () => void {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }

  rollup(): TraceRollup {
    let turnCount = 0;
    let totalInput = 0;
    let totalOutput = 0;
    let totalCacheRead = 0;
    let totalCacheWrite = 0;
    let totalCostUsd = 0;
    let toolCallCount = 0;
    let toolErrorCount = 0;
    let lastTurnEndTs: number | null = null;
    let modeDeniedCount = 0;
    for (const e of this.buf) {
      if (e.type === "turn_end") {
        turnCount++;
        totalInput += e.usage.input;
        totalOutput += e.usage.output;
        totalCacheRead += e.usage.cacheRead;
        totalCacheWrite += e.usage.cacheWrite;
        totalCostUsd += e.usage.cost.total;
        lastTurnEndTs = e.ts;
      } else if (e.type === "tool_end") {
        toolCallCount++;
        if (e.isError) toolErrorCount++;
      } else if (e.type === "mode_denied") {
        modeDeniedCount++;
      }
    }
    const reads = totalCacheRead;
    const denom = totalInput + reads;
    return {
      turnCount,
      totalInput,
      totalOutput,
      totalCacheRead,
      totalCacheWrite,
      totalCostUsd,
      cacheHitRate: denom > 0 ? reads / denom : 0,
      toolCallCount,
      toolErrorCount,
      lastTurnEndTs,
      modeDeniedCount,
    };
  }

  toJsonl(): string {
    return this.buf.map((e) => JSON.stringify(e)).join("\n") + (this.buf.length ? "\n" : "");
  }

  summary(): string {
    const r = this.rollup();
    return [
      `turns=${r.turnCount}`,
      `tools=${r.toolCallCount}`,
      `errors=${r.toolErrorCount}`,
      `cache-hit=${(r.cacheHitRate * 100).toFixed(0)}%`,
      `in=${r.totalInput}`,
      `out=${r.totalOutput}`,
      `cost=$${r.totalCostUsd.toFixed(4)}`,
    ].join(" ");
  }
}
