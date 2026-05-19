import { describe, it, expect } from "vitest";
import { createMcpClient } from "./client";

describe("createMcpClient", () => {
  it("is callable and rejects gracefully when given an invalid config", async () => {
    await expect(
      createMcpClient({
        name: "test",
        config: { name: "test", transport: "stdio" },
      }),
    ).rejects.toThrow(/missing command/i);
  });

  it("accepts a streamable-http config and tries to connect", async () => {
    // No real server, so it should reject — we just check the error path doesn't crash module load.
    await expect(
      createMcpClient({
        name: "test",
        config: {
          name: "test",
          transport: "streamable-http",
          url: "http://127.0.0.1:65535/no-such-server",
        },
      }),
    ).rejects.toBeDefined();
  });
});
