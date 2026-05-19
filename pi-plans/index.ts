import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { join } from "node:path";
import { homedir } from "node:os";
import { createPlanStore } from "./store";
import { readDraftRegistry } from "../pi-drafts/registry-host";

const PLAN_ROOT = process.env.PI_PLAN_ROOT ?? join(homedir(), ".pi", "agent", "plans");

export default function (pi: ExtensionAPI) {
  const store = createPlanStore({ root: PLAN_ROOT });

  pi.registerTool({
    name: "propose_plan_draft",
    label: "Propose plan draft",
    description: "Propose a structured plan. Returns a draft token. The user must run /plan approve <token> to ratify and switch out of planning profile.",
    parameters: Type.Object({
      title: Type.String({ description: "Short plan title." }),
      objective: Type.String({ description: "One-sentence objective." }),
      body: Type.String({ description: "Full plan body in Markdown." }),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const registry = readDraftRegistry(pi);
      if (!registry) throw new Error("pi-drafts extension not loaded.");
      const token = registry.propose({ kind: "plan", payload: params });
      pi.appendEntry("pi-plan-proposed", { token, title: params.title });
      const msg = `Plan proposed (token ${token}). Run /plan approve ${token} to materialise.`;
      if (ctx?.hasUI) ctx.ui.notify(msg, "info");
      return {
        content: [{ type: "text" as const, text: msg }],
        details: { token, title: params.title },
      };
    },
  });

  pi.registerTool({
    name: "read_active_plan",
    label: "Read active plan",
    description: "List active plan artifacts and read one by id.",
    parameters: Type.Object({
      id: Type.Optional(Type.String()),
    }),
    async execute(_id, params): Promise<any> {
      if (!params.id) {
        const list = await store.listActive();
        return {
          content: [{ type: "text" as const, text: list.map((p) => `${p.id} — ${p.title}`).join("\n") || "(no active plans)" }],
          details: { plans: list },
        };
      }
      const body = await store.readPlan(params.id);
      return {
        content: [{ type: "text" as const, text: body }],
        details: { id: params.id, body },
      };
    },
  });

  pi.registerCommand("plan", {
    description: "Manage plans: list / approve / archive / current",
    getArgumentCompletions: (prefix: string) =>
      ["list", "approve", "archive", "current"].filter((v) => v.startsWith(prefix)).map((value) => ({ value, label: value })),
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const sub = args.trim().split(/\s+/, 1)[0]?.toLowerCase() ?? "list";
      const tail = args.trim().slice(sub.length).trim();
      const notify = (m: string, k: "info" | "warning" | "error" = "info") => {
        if (ctx.hasUI) ctx.ui.notify(m, k);
        else process.stdout.write(m + "\n");
      };
      if (sub === "list" || sub === "current") {
        const list = await store.listActive();
        notify(list.map((p) => `${p.id} — ${p.title}`).join("\n") || "(no active plans)");
        return;
      }
      if (sub === "approve") {
        const registry = readDraftRegistry(pi);
        if (!registry) { notify("pi-drafts not loaded.", "error"); return; }
        const draft = registry.ratify(tail);
        if (!draft || draft.kind !== "plan") {
          notify(`Unknown or expired plan token: ${tail}`, "error");
          return;
        }
        const payload = draft.payload as { title: string; objective: string; body: string };
        const meta = await store.writePlan(payload);
        pi.appendEntry("pi-plan-ratified", { token: tail, planId: meta.id, path: meta.path });
        notify(`Plan ratified: ${meta.id} → ${meta.path}\nNow run /mode workspace-write to begin executing.`);
        return;
      }
      if (sub === "archive") {
        if (!tail) { notify("Usage: /plan archive <id>", "error"); return; }
        await store.archive(tail);
        notify(`Plan archived: ${tail}`);
        return;
      }
      notify(`Unknown subcommand: ${sub}`, "error");
    },
  });
}
