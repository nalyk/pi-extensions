import { describe, it, expect } from "vitest";
import { createFakePi } from "../evals/harness";
import { registerMcpTools } from "./register";

describe("registerMcpTools", () => {
  it("namespaces MCP tool names as mcp_<server>__<tool>", async () => {
    const pi = createFakePi();
    const fakeClient = {
      async listTools() {
        return [
          { name: "echo", description: "Echo back", inputSchema: { type: "object" } },
          { name: "do_thing", description: "Do a thing", inputSchema: { type: "object", properties: { x: { type: "string" } } } },
        ];
      },
      async callTool(name: string, args: unknown) {
        return { content: [{ type: "text", text: `called ${name} with ${JSON.stringify(args)}` }] };
      },
      async close() {},
    };
    await registerMcpTools(pi, "myserver", fakeClient as any);
    expect(pi._registered.tools.has("mcp_myserver__echo")).toBe(true);
    expect(pi._registered.tools.has("mcp_myserver__do_thing")).toBe(true);
  });

  it("the registered tool routes execute() to the MCP client", async () => {
    const pi = createFakePi();
    const fakeClient = {
      async listTools() {
        return [{ name: "ping", description: "ping", inputSchema: { type: "object" } }];
      },
      async callTool(name: string, args: unknown) {
        return { content: [{ type: "text", text: `pong:${name}:${JSON.stringify(args)}` }] };
      },
      async close() {},
    };
    await registerMcpTools(pi, "srv", fakeClient as any);
    const tool = pi._registered.tools.get("mcp_srv__ping") as any;
    const result = await tool.execute("id", { foo: "bar" }, undefined, undefined, { hasUI: false });
    expect(result.content[0].text).toContain("pong:ping");
  });
});
