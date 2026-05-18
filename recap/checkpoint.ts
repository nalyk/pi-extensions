export interface SessionCheckpoint {
  version: 1;
  cwd: string;
  gitBranch?: string;
  goal: string;
  planSteps: string[];
  unresolvedToolCalls: string[];
  openFiles: string[];
  lastDecision: string;
  blockers: string[];
  nextStep: string;
  confidence: number;
}

function clamp01(n: unknown): number {
  if (typeof n !== "number" || !Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

export function parseCheckpoint(text: string): SessionCheckpoint | null {
  let raw: any;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== "object") return null;
  if (raw.version !== 1) return null;
  if (typeof raw.cwd !== "string") return null;
  return {
    version: 1,
    cwd: raw.cwd,
    gitBranch: typeof raw.gitBranch === "string" ? raw.gitBranch : undefined,
    goal: typeof raw.goal === "string" ? raw.goal : "",
    planSteps: asStringArray(raw.planSteps),
    unresolvedToolCalls: asStringArray(raw.unresolvedToolCalls),
    openFiles: asStringArray(raw.openFiles),
    lastDecision: typeof raw.lastDecision === "string" ? raw.lastDecision : "",
    blockers: asStringArray(raw.blockers),
    nextStep: typeof raw.nextStep === "string" ? raw.nextStep : "",
    confidence: clamp01(raw.confidence),
  };
}

export function formatCheckpoint(c: SessionCheckpoint): string {
  const lines: string[] = [];
  lines.push(`**Goal:** ${c.goal || "(unspecified)"}`);
  if (c.gitBranch) lines.push(`**Git branch:** ${c.gitBranch}`);
  lines.push(`**Working directory:** ${c.cwd}`);
  if (c.planSteps.length) {
    lines.push("**Plan steps:**");
    for (const s of c.planSteps) lines.push(`  - ${s}`);
  }
  if (c.unresolvedToolCalls.length) {
    lines.push("**Unresolved tool calls:**");
    for (const t of c.unresolvedToolCalls) lines.push(`  - ${t}`);
  }
  if (c.openFiles.length) lines.push(`**Open files:** ${c.openFiles.join(", ")}`);
  if (c.lastDecision) lines.push(`**Last decision:** ${c.lastDecision}`);
  if (c.blockers.length) {
    lines.push("**Blockers:**");
    for (const b of c.blockers) lines.push(`  - ${b}`);
  }
  lines.push(`**Next step:** ${c.nextStep || "(unspecified)"}`);
  lines.push(`**Confidence:** ${(c.confidence * 100).toFixed(0)}%`);
  return lines.join("\n");
}
