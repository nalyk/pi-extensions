import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readMcpConfig, type McpServerConfig } from "./config";

describe("readMcpConfig", () => {
  it("returns empty list when config file is missing", async () => {
    expect(await readMcpConfig("/no/such/path.json")).toEqual([]);
  });

  it("parses a stdio server config", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-mcp-cfg-"));
    const file = join(dir, "mcp.json");
    writeFileSync(file, JSON.stringify({
      servers: {
        "my-server": {
          transport: "stdio",
          command: "node",
          args: ["./mcp-server.js"],
          env: { FOO: "bar" },
        },
      },
    }));
    const servers = await readMcpConfig(file);
    expect(servers).toEqual<McpServerConfig[]>([
      {
        name: "my-server",
        transport: "stdio",
        command: "node",
        args: ["./mcp-server.js"],
        env: { FOO: "bar" },
        url: undefined,
        headers: undefined,
      },
    ]);
    rmSync(dir, { recursive: true, force: true });
  });

  it("parses a streamable-http server config", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-mcp-cfg-"));
    const file = join(dir, "mcp.json");
    writeFileSync(file, JSON.stringify({
      servers: {
        "remote-srv": {
          transport: "streamable-http",
          url: "https://mcp.example.com",
          headers: { Authorization: "Bearer x" },
        },
      },
    }));
    const servers = await readMcpConfig(file);
    expect(servers[0]).toMatchObject({
      name: "remote-srv",
      transport: "streamable-http",
      url: "https://mcp.example.com",
    });
    rmSync(dir, { recursive: true, force: true });
  });

  it("rejects unknown transport", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-mcp-cfg-"));
    const file = join(dir, "mcp.json");
    writeFileSync(file, JSON.stringify({
      servers: { x: { transport: "carrier-pigeon" } },
    }));
    await expect(readMcpConfig(file)).rejects.toThrow(/transport/i);
    rmSync(dir, { recursive: true, force: true });
  });
});
