export type Profile = "read-only" | "workspace-write" | "danger";

export const PROFILES: readonly Profile[] = ["read-only", "workspace-write", "danger"];

export type Decision =
  | { type: "allow" }
  | { type: "deny"; reason: string }
  | { type: "draft"; reason: string };

const READ_ONLY_TOOLS = new Set<string>([
  "Read", "Grep", "Glob", "LS", "WebFetch", "WebSearch",
  "TaskList", "TaskGet", "TaskReadyList", "get_goal",
  "ProcessTaskList", "ProcessTaskRead", "TaskOutput",
]);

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

  if (profile === "read-only") {
    if (WRITE_TOOLS.has(toolName) || EXEC_TOOLS.has(toolName)) {
      return {
        type: "deny",
        reason: `Tool ${toolName} is blocked by the read-only profile. Run /mode workspace-write to switch.`,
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
