export const MIN_TURNS = 5;
export const MIN_ELAPSED_MS = 5 * 60_000;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60_000;

export type ProjectionGate = "ok" | "insufficient_data" | "too_short";

export function projectionGate(input: { turnCount: number; elapsedMs: number }): ProjectionGate {
  if (input.turnCount < MIN_TURNS) return "insufficient_data";
  if (input.elapsedMs < MIN_ELAPSED_MS) return "too_short";
  return "ok";
}

export function projectMonthly(input: {
  turnCount: number;
  elapsedMs: number;
  totalCostUsd: number;
}): number | null {
  if (projectionGate(input) !== "ok") return null;
  return (input.totalCostUsd / input.elapsedMs) * THIRTY_DAYS_MS;
}
