export type OrchestratorMode = "idle" | "planning" | "goal_active";

const IDLE = [
  "get_goal",
  "TaskList",
  "TaskReadyList",
];

const PLANNING_ADDITIONAL = [
  "create_goal_draft",
  "TaskCreate",
  "TaskUpdate",
];

const GOAL_ACTIVE_ADDITIONAL = [
  "TaskDelete",
  "TaskEvidenceAdd",
  "TaskComplete",
  "ProcessTaskStart",
  "ProcessTaskStop",
  "ProcessTaskList",
  "ProcessTaskOutput",
  "update_goal_draft",
  "ratify_goal_completion",
  "TodoWrite",
];

export function activeToolsFor(mode: OrchestratorMode): string[] {
  if (mode === "idle") return IDLE.slice();
  if (mode === "planning") return [...IDLE, ...PLANNING_ADDITIONAL];
  return [...IDLE, ...PLANNING_ADDITIONAL, ...GOAL_ACTIVE_ADDITIONAL];
}
