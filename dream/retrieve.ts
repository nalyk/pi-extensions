import type { MemoryFact } from "./fact";

const TOKEN_RE = /[a-z0-9]+/gi;

function tokens(text: string): string[] {
  return (text.toLowerCase().match(TOKEN_RE) ?? []).filter((t) => t.length > 2);
}

export function scoreFact(query: string, fact: MemoryFact): number {
  const q = new Set(tokens(query));
  if (q.size === 0) return 0;
  const f = tokens(fact.text);
  let hits = 0;
  for (const t of f) if (q.has(t)) hits++;
  // Combine with confidence (recency-weighted via confidence proxy)
  return hits === 0 ? 0 : hits * (0.5 + 0.5 * fact.confidence);
}

export function topK(query: string, facts: MemoryFact[], k: number): MemoryFact[] {
  return facts
    .map((f) => ({ f, s: scoreFact(query, f) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, k)
    .map((x) => x.f);
}
