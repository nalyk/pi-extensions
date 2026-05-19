export interface UsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

function parseLines(jsonl: string): unknown[] {
  return jsonl.split("\n").map((line) => {
    if (!line.trim()) return undefined;
    try { return JSON.parse(line); } catch { return undefined; }
  }).filter((v): v is unknown => v !== undefined);
}

export function extractFinalAssistantText(jsonl: string): string {
  const events = parseLines(jsonl) as Array<{ type?: string; text?: string }>;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e?.type === "assistant_message" && typeof e.text === "string") {
      return e.text;
    }
  }
  return "";
}

export function parseUsageTotals(jsonl: string): UsageTotals {
  const events = parseLines(jsonl) as Array<{ type?: string; usage?: Partial<UsageTotals> }>;
  const totals: UsageTotals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  for (const e of events) {
    if (e?.type === "usage" && e.usage) {
      totals.input += e.usage.input ?? 0;
      totals.output += e.usage.output ?? 0;
      totals.cacheRead += e.usage.cacheRead ?? 0;
      totals.cacheWrite += e.usage.cacheWrite ?? 0;
    }
  }
  return totals;
}
