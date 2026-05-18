export type FactType = "preference" | "decision" | "todo" | "context";
const FACT_TYPES = new Set<FactType>(["preference", "decision", "todo", "context"]);

export interface MemoryFact {
  id: string;
  type: FactType;
  created: string;
  updated: string;
  source_sessions: string[];
  confidence: number;
  reviewed_at: string;
  text: string;
}

const FRONT_RE = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/;

function parseScalar(value: string): string {
  return value.trim().replace(/^['"]|['"]$/g, "");
}

function parseArray(value: string): string[] {
  const m = value.match(/^\s*\[(.*)\]\s*$/);
  if (!m) return [];
  return m[1]
    .split(",")
    .map((x) => x.trim().replace(/^['"]|['"]$/g, ""))
    .filter(Boolean);
}

function clamp01(n: unknown): number {
  const v = typeof n === "number" ? n : Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

export function parseFactFile(text: string): MemoryFact | null {
  const m = text.match(FRONT_RE);
  if (!m) return null;
  const fm: Record<string, string> = {};
  for (const line of m[1].split("\n")) {
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    fm[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  if (!fm.id || !fm.type || !fm.created || !fm.updated) return null;
  if (!FACT_TYPES.has(fm.type as FactType)) return null;
  return {
    id: parseScalar(fm.id),
    type: fm.type as FactType,
    created: parseScalar(fm.created),
    updated: parseScalar(fm.updated),
    source_sessions: parseArray(fm.source_sessions ?? "[]"),
    confidence: clamp01(fm.confidence ?? "0"),
    reviewed_at: parseScalar(fm.reviewed_at ?? fm.updated),
    text: m[2].trim(),
  };
}

export function serializeFact(f: MemoryFact): string {
  const lines = [
    "---",
    `id: ${f.id}`,
    `type: ${f.type}`,
    `created: ${f.created}`,
    `updated: ${f.updated}`,
    `source_sessions: [${f.source_sessions.map((s) => `"${s}"`).join(", ")}]`,
    `confidence: ${f.confidence}`,
    `reviewed_at: ${f.reviewed_at}`,
    "---",
    f.text,
  ];
  return lines.join("\n");
}
