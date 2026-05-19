const SHARED = Symbol.for("pi-extensions.orch-mode");

export function publishOrchestratorMode(host: object, read: () => string): void {
  (host as Record<symbol, unknown>)[SHARED] = read;
}

export function readOrchestratorMode(host: object): string {
  const fn = (host as Record<symbol, unknown>)[SHARED] as (() => string) | undefined;
  return fn?.() ?? "unknown";
}
