import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { homedir } from "node:os";
import { readMcpConfig } from "./config";
import { createMcpClient, type McpClient } from "./client";
import { registerMcpTools } from "./register";

const CONFIG_PATH = process.env.PI_MCP_CONFIG ?? join(homedir(), ".pi", "agent", "mcp.json");
const liveClients = new Map<string, McpClient>();

export default function (pi: ExtensionAPI) {
  pi.on("session_start", async () => {
    let servers;
    try {
      servers = await readMcpConfig(CONFIG_PATH);
    } catch (err) {
      console.warn(`[pi-mcp] Failed to read config: ${(err as Error).message}`);
      return;
    }
    for (const s of servers) {
      try {
        const client = await createMcpClient({ name: s.name, config: s });
        liveClients.set(s.name, client);
        await registerMcpTools(pi, s.name, client);
      } catch (err) {
        console.warn(`[pi-mcp] Failed to connect ${s.name}: ${(err as Error).message}`);
      }
    }
  });

  pi.on("session_shutdown", async () => {
    for (const [name, client] of liveClients) {
      try { await client.close(); } catch { /* best effort */ }
      liveClients.delete(name);
    }
  });

  pi.registerCommand("mcp", {
    description: "List connected MCP servers",
    handler: async (_args, ctx) => {
      const text = liveClients.size
        ? [...liveClients.keys()].map((n) => `- ${n}`).join("\n")
        : "(no MCP servers connected)";
      if (ctx.hasUI) ctx.ui.notify(text, "info");
      else process.stdout.write(text + "\n");
    },
  });
}
