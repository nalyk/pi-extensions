import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { createDraftRegistry } from "../_lib";
import { publishDraftRegistry } from "./registry-host";

export default function (pi: ExtensionAPI) {
  const registry = createDraftRegistry({ ttlMs: 60 * 60_000 });
  publishDraftRegistry(pi, registry);

  pi.registerCommand("accept", {
    description: "Ratify a draft action by token (issued by a *_draft tool)",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const token = args.trim();
      const notify = (m: string, k: "info" | "warning" | "error" = "info") => {
        if (ctx.hasUI) ctx.ui.notify(m, k);
        else process.stdout.write(m + "\n");
      };
      if (!token) {
        notify("Usage: /accept <token>", "error");
        return;
      }
      const draft = registry.ratify(token);
      if (!draft) {
        notify(`Unknown or expired token: ${token}`, "error");
        return;
      }
      pi.appendEntry("pi-draft-ratified", { token, kind: draft.kind, payload: draft.payload });
      notify(`Draft ratified: ${draft.kind} (token ${token})`);
    },
  });

  pi.registerCommand("draft", {
    description: "Manage pending drafts (list / reject / show)",
    getArgumentCompletions: (prefix: string) =>
      ["list", "reject", "show"].filter((v) => v.startsWith(prefix)).map((value) => ({ value, label: value })),
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const sub = args.trim().split(/\s+/, 1)[0]?.toLowerCase() ?? "list";
      const tail = args.trim().slice(sub.length).trim();
      const notify = (m: string, k: "info" | "warning" | "error" = "info") => {
        if (ctx.hasUI) ctx.ui.notify(m, k);
        else process.stdout.write(m + "\n");
      };
      if (sub === "list") {
        const pending = registry.pending();
        if (pending.length === 0) {
          notify("No drafts pending.");
          return;
        }
        const lines = pending.map((d) =>
          `${d.token} [${d.kind}] ${new Date(d.createdAt).toISOString()}`,
        );
        notify(lines.join("\n"));
        return;
      }
      if (sub === "reject") {
        if (!tail) {
          notify("Usage: /draft reject <token>", "error");
          return;
        }
        registry.reject(tail);
        notify(`Rejected ${tail}.`);
        return;
      }
      if (sub === "show") {
        const d = registry.peek(tail);
        if (!d) {
          notify(`Unknown or expired token: ${tail}`, "error");
          return;
        }
        notify(JSON.stringify({ token: d.token, kind: d.kind, payload: d.payload }, null, 2));
        return;
      }
      notify(`Unknown subcommand: ${sub}`, "error");
    },
  });
}
