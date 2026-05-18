export interface CostRates {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface UsageBuckets {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export function computeCost(u: UsageBuckets, r: CostRates): number {
  return (
    (u.input * r.input + u.output * r.output + u.cacheRead * r.cacheRead + u.cacheWrite * r.cacheWrite) /
    1_000_000
  );
}

export function cacheHitRate(u: { input: number; cacheRead: number }): number {
  const denom = u.input + u.cacheRead;
  return denom > 0 ? u.cacheRead / denom : 0;
}
