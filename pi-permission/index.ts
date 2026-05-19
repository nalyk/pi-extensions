import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { decide, PROFILES, type Profile } from "./profiles";

const STATE_TYPE = "pi-permission-state-v1";
const DEFAULT_PROFILE: Profile = "workspace-write";

interface PersistedState {
  profile: Profile;
  updatedAt: number;
}

let currentProfile: Profile = DEFAULT_PROFILE;

function persist(pi: ExtensionAPI, profile: Profile): void {
  pi.appendEntry(STATE_TYPE, { profile, updatedAt: Date.now() } satisfies PersistedState);
}

function isProfile(s: string): s is Profile {
  return (PROFILES as readonly string[]).includes(s);
}

export default function (pi: ExtensionAPI) {
  pi.on("session_start", (_event, ctx) => {
    try {
      const branch = ctx.sessionManager.getBranch();
      for (let i = branch.length - 1; i >= 0; i--) {
        const e = branch[i];
        if (e.type === "custom" && (e as any).customType === STATE_TYPE) {
          const data = (e as any).data as Partial<PersistedState> | undefined;
          if (data && typeof data.profile === "string" && isProfile(data.profile)) {
            currentProfile = data.profile;
            return;
          }
        }
      }
    } catch {
      currentProfile = DEFAULT_PROFILE;
    }
  });

  pi.on("tool_call", (event) => {
    const args = (event.input ?? {}) as Record<string, unknown>;
    const decision = decide(event.toolName, args, currentProfile);
    if (decision.type === "deny") {
      return { block: true, reason: decision.reason };
    }
    if (decision.type === "draft") {
      return {
        block: true,
        reason:
          decision.reason +
          " (Reproduce with /mode danger for this single call, or refactor into a draft.)",
      };
    }
  });

  pi.registerCommand("mode", {
    description: "Show or switch the current permission profile (read-only / workspace-write / danger)",
    getArgumentCompletions: (prefix: string) =>
      PROFILES.filter((p) => p.startsWith(prefix)).map((p) => ({ value: p, label: p })),
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const target = args.trim().toLowerCase();
      const notify = (msg: string, kind: "info" | "warning" | "error" = "info") => {
        if (ctx.hasUI) ctx.ui.notify(msg, kind);
        else process.stdout.write(msg + "\n");
      };
      if (!target) {
        notify(`Current profile: ${currentProfile}`);
        return;
      }
      if (!isProfile(target)) {
        notify(`Unknown profile: ${target}. Choices: ${PROFILES.join(", ")}`, "error");
        return;
      }
      currentProfile = target;
      persist(pi, target);
      notify(`Profile switched to ${target}.`);
    },
  });
}
