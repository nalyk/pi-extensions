/**
 * Wraps @modelcontextprotocol/sdk Client. Exposes a narrow surface:
 * listTools() and callTool() — matching what pi-mcp/register.ts needs.
 *
 * SDK import paths (verified against @modelcontextprotocol/sdk v1.29.0):
 *   @modelcontextprotocol/sdk/client          → Client class
 *   @modelcontextprotocol/sdk/client/stdio    → StdioClientTransport
 *   @modelcontextprotocol/sdk/client/streamableHttp → StreamableHTTPClientTransport
 */
import { Client } from "@modelcontextprotocol/sdk/client";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp";
import type { McpServerConfig } from "./config";

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpClient {
  listTools(): Promise<McpTool[]>;
  callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{
    content: Array<{ type: string; text?: string }>;
    isError?: boolean;
  }>;
  close(): Promise<void>;
}

export interface CreateOptions {
  name: string;
  /** For tests: caller supplies a pre-constructed SDK-compatible transport. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  transport?: any;
  config?: McpServerConfig;
}

function makeClient(name: string): Client {
  return new Client(
    { name: `pi-mcp-${name}`, version: "0.0.1" },
    { capabilities: {} },
  );
}

export async function createMcpClient(opts: CreateOptions): Promise<McpClient> {
  let client: Client;

  if (opts.transport) {
    // Test / custom path: caller supplies a transport object.
    client = makeClient(opts.name);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await client.connect(opts.transport as any);
  } else if (opts.config) {
    const cfg = opts.config;

    if (cfg.transport === "stdio") {
      if (!cfg.command) {
        throw new Error(
          `stdio server "${cfg.name}" missing command`,
        );
      }
      const transport = new StdioClientTransport({
        command: cfg.command,
        args: cfg.args ?? [],
        env: cfg.env,
      });
      client = makeClient(opts.name);
      await client.connect(transport);
    } else if (cfg.transport === "streamable-http" || cfg.transport === "sse") {
      if (!cfg.url) {
        throw new Error(
          `http server "${cfg.name}" missing url`,
        );
      }
      const transport = new StreamableHTTPClientTransport(
        new URL(cfg.url),
        cfg.headers
          ? { requestInit: { headers: cfg.headers } }
          : undefined,
      );
      client = makeClient(opts.name);
      await client.connect(transport);
    } else {
      throw new Error(`Unsupported transport: ${(cfg as McpServerConfig).transport}`);
    }
  } else {
    throw new Error("createMcpClient requires either transport or config");
  }

  return {
    async listTools(): Promise<McpTool[]> {
      const r = await client.listTools();
      return r.tools.map((t) => ({
        name: t.name,
        description: t.description ?? "",
        inputSchema: t.inputSchema as Record<string, unknown>,
      }));
    },

    async callTool(name, args) {
      const r = await client.callTool({ name, arguments: args });
      return {
        content: (r.content ?? []) as Array<{ type: string; text?: string }>,
        isError: r.isError as boolean | undefined,
      };
    },

    async close() {
      await client.close();
    },
  };
}
