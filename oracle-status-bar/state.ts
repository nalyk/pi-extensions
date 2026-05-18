import type { Trace, TraceRollup } from "../_lib";

export interface OracleState {
  trace: Trace;
  lastRollup: TraceRollup;
  sessionStartedAt: number;
  redrawRequested: boolean;
  ctxNullable: { contextWindowTokens: number; usedTokens: number } | null;
  unsubs: Array<() => void>;
}

export function createOracleState(trace: Trace): OracleState {
  return {
    trace,
    lastRollup: trace.rollup(),
    sessionStartedAt: Date.now(),
    redrawRequested: false,
    ctxNullable: null,
    unsubs: [],
  };
}

export function disposeOracleState(state: OracleState): void {
  for (const u of state.unsubs) u();
  state.unsubs = [];
}
