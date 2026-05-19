export type OrchestratorMode = "idle" | "goal_active";

export const IDLE_ONLY: readonly string[] = Object.freeze([
  "get_goal",
  "TaskList",
  "TaskReadyList",
  "TaskGet",
  "create_goal_draft",
]);

export const GOAL_ACTIVE_ONLY: readonly string[] = Object.freeze([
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
]);

const ALL_ORCH_TOOLS = new Set<string>([...IDLE_ONLY, ...GOAL_ACTIVE_ONLY]);
const GOAL_ONLY = new Set<string>(GOAL_ACTIVE_ONLY);

let mode: OrchestratorMode = "idle";

export function currentMode(): OrchestratorMode {
  return mode;
}

export function setMode(m: OrchestratorMode): void {
  mode = m;
}

export function isToolAllowedIn(toolName: string, m: OrchestratorMode): boolean {
  if (!ALL_ORCH_TOOLS.has(toolName)) return true; // foreign tool — not our concern
  if (m === "goal_active") return true;
  return !GOAL_ONLY.has(toolName);
}

export interface ToolCallBlock {
  block: true;
  reason: string;
}

export function evaluateToolCall(toolName: string): ToolCallBlock | undefined {
  if (isToolAllowedIn(toolName, currentMode())) return undefined;
  return {
    block: true,
    reason:
      `Tool ${toolName} requires an active /goal. Current mode: ${currentMode()}. ` +
      "Propose a goal via create_goal_draft and confirm with /goal accept <token>.",
  };
}
