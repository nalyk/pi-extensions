import { describe, it, expect } from "vitest";
import { createFakePi } from "./harness";

describe("createFakePi", () => {
  it("captures registered tools, commands, and event handlers", () => {
    const pi = createFakePi();
    pi.registerTool({
      name: "TestTool",
      label: "Test",
      description: "test",
      parameters: {} as never,
      async execute() { return { content: [], details: {} }; },
    } as never);
    pi.registerCommand("test", { description: "t", handler: async () => {} });
    pi.on("turn_start", async () => {});

    expect(pi._registered.tools.has("TestTool")).toBe(true);
    expect(pi._registered.commands.has("test")).toBe(true);
    expect(pi._registered.eventHandlers.get("turn_start")?.length).toBe(1);
  });

  it("appendEntry stores entries that getBranch returns", () => {
    const pi = createFakePi();
    pi.appendEntry("custom-type", { hello: "world" });
    const branch = pi._sessionManager.getBranch();
    expect(branch).toContainEqual(
      expect.objectContaining({ type: "custom", customType: "custom-type", data: { hello: "world" } }),
    );
  });

  it("setActiveTools updates getActiveTools", () => {
    const pi = createFakePi();
    pi.setActiveTools(["A", "B"]);
    expect(pi.getActiveTools()).toEqual(["A", "B"]);
  });

  it("emit() runs registered handlers and returns their results", async () => {
    const pi = createFakePi();
    pi.on("tool_call", () => ({ block: true, reason: "test" }));
    const result = await pi.emit("tool_call", { toolName: "X", input: {} }, { hasUI: false });
    expect(result).toEqual({ block: true, reason: "test" });
  });
});
