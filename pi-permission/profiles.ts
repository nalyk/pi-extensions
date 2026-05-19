export type Profile = "read-only" | "workspace-write" | "danger" | "planning";

export const PROFILES: readonly Profile[] = ["read-only", "workspace-write", "danger", "planning"];

export type Decision =
  | { type: "allow" }
  | { type: "deny"; reason: string }
  | { type: "draft"; reason: string };

const READ_ONLY_TOOLS = new Set<string>([
  "Read", "Grep", "Glob", "LS", "WebFetch", "WebSearch",
  "TaskList", "TaskGet", "TaskReadyList", "get_goal",
  "ProcessTaskList", "ProcessTaskRead", "TaskOutput",
]);

const PLAN_TOOLS = new Set<string>(["propose_plan_draft", "read_active_plan"]);

const WRITE_TOOLS = new Set<string>([
  "Write", "Edit", "NotebookEdit", "MultiEdit",
  "TaskCreate", "TaskUpdate", "TaskClaim", "TaskRelease", "TaskEvidenceAdd",
  "ProcessTaskCleanup",
]);

const EXEC_TOOLS = new Set<string>([
  "Bash", "ProcessTaskStart", "ProcessTaskStop", "TaskStop",
]);

const NETWORK_HINTS = [/curl /i, /wget /i, /\bnpm publish/i, /git push/i, /ssh /i];

function looksNetworky(args: Record<string, unknown>): boolean {
  const cmd = typeof args.command === "string" ? args.command : "";
  return NETWORK_HINTS.some((re) => re.test(cmd));
}

export function decide(
  toolName: string,
  args: Record<string, unknown>,
  profile: Profile,
): Decision {
  if (profile === "danger") return { type: "allow" };

  if (READ_ONLY_TOOLS.has(toolName)) return { type: "allow" };
  if (PLAN_TOOLS.has(toolName)) return { type: "allow" };

  if (profile === "planning") {
    if (WRITE_TOOLS.has(toolName) || EXEC_TOOLS.has(toolName)) {
      return {
        type: "deny",
        reason: `Tool ${toolName} is blocked while in planning profile. Switch to workspace-write via /plan approve <id> or /mode workspace-write.`,
      };
    }
    return { type: "allow" };
  }

  if (profile === "read-only") {
    if (WRITE_TOOLS.has(toolName) || EXEC_TOOLS.has(toolName)) {
      return {
        type: "deny",
        reason: `Tool ${toolName} requires a write-capable profile. Current profile: read-only. Run /mode workspace-write to switch.`,
      };
    }
    return { type: "allow" };
  }

  // workspace-write
  if (EXEC_TOOLS.has(toolName) && looksNetworky(args)) {
    return {
      type: "draft",
      reason: `Tool ${toolName} looks network-bound (matched a network heuristic). Run with /mode danger or split into a draft.`,
    };
  }
  return { type: "allow" };
}
