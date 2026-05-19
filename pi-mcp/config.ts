import { readFile } from "node:fs/promises";

export type McpTransport = "stdio" | "streamable-http" | "sse";

export interface McpServerConfig {
  name: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
}

const VALID_TRANSPORTS = new Set<string>(["stdio", "streamable-http", "sse"]);

export async function readMcpConfig(path: string): Promise<McpServerConfig[]> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  const parsed = JSON.parse(raw) as { servers?: Record<string, Partial<McpServerConfig>> };
  if (!parsed.servers) return [];
  const out: McpServerConfig[] = [];
  for (const [name, spec] of Object.entries(parsed.servers)) {
    const transport = (spec.transport ?? "stdio") as McpTransport;
    if (!VALID_TRANSPORTS.has(transport)) {
      throw new Error(`Server ${name}: unknown transport ${transport}`);
    }
    out.push({
      name,
      transport,
      command: spec.command,
      args: spec.args,
      env: spec.env,
      url: spec.url,
      headers: spec.headers,
    });
  }
  return out;
}
