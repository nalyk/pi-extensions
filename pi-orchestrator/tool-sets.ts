import { IDLE_ONLY, GOAL_ACTIVE_ONLY, type OrchestratorMode } from "./mode-guard";

export type { OrchestratorMode };

export const ALL_ORCHESTRATOR_TOOLS: readonly string[] = Object.freeze([
  ...IDLE_ONLY,
  ...GOAL_ACTIVE_ONLY,
]);

export function activeToolsFor(mode: OrchestratorMode): string[] {
  if (mode === "idle") return IDLE_ONLY.slice();
  return [...IDLE_ONLY, ...GOAL_ACTIVE_ONLY];
}
