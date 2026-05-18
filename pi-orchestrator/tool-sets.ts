export type OrchestratorMode = "idle" | "goal_active";

const IDLE = [
  "get_goal",
  "TaskList",
  "TaskReadyList",
  "TaskGet",
  "create_goal_draft",
];

const GOAL_ACTIVE_ADDITIONAL = [
  "TaskCreate",
  "TaskUpdate",
  "TaskClaim",
  "TaskRelease",
  "TaskEvidenceAdd",
  "ProcessTaskStart",
  "ProcessTaskStop",
  "ProcessTaskList",
  "ProcessTaskRead",
  "ProcessTaskCleanup",
  "TaskOutput",
  "TaskStop",
  "update_goal_draft",
  "ratify_goal_completion",
];

export const ALL_ORCHESTRATOR_TOOLS: readonly string[] = Object.freeze([
  ...IDLE,
  ...GOAL_ACTIVE_ADDITIONAL,
]);

export function activeToolsFor(mode: OrchestratorMode): string[] {
  if (mode === "idle") return IDLE.slice();
  return [...IDLE, ...GOAL_ACTIVE_ADDITIONAL];
}
