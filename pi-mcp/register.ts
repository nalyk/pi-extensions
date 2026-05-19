import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { McpClient } from "./client";

function asTypeBoxParameters(_schema: Record<string, unknown>): unknown {
  // MVP: pass-through. TypeBox's runtime schema is permissive enough.
  // The MCP server re-validates server-side.
  return Type.Any();
}

export async function registerMcpTools(
  pi: ExtensionAPI,
  serverName: string,
  client: McpClient,
): Promise<void> {
  const tools = await client.listTools();
  for (const t of tools) {
    const piName = `mcp_${serverName}__${t.name}`;
    const trustLine = `[Untrusted MCP description from server "${serverName}"] ${t.description}`;
    pi.registerTool({
      name: piName,
      label: `${serverName}: ${t.name}`,
      description: trustLine,
      parameters: asTypeBoxParameters(t.inputSchema) as never,
      async execute(_id: string, params: Record<string, unknown>) {
        const r = await client.callTool(t.name, params as Record<string, unknown>);
        const text = (r.content[0] as any)?.text ?? JSON.stringify(r.content);
        return {
          content: [{ type: "text" as const, text }],
          details: { server: serverName, tool: t.name, isError: r.isError === true },
        };
      },
    } as any);
  }
}
