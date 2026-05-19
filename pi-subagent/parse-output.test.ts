import { describe, it, expect } from "vitest";
import { extractFinalAssistantText, parseUsageTotals } from "./parse-output";

const sampleJsonl = [
  JSON.stringify({ type: "assistant_message", text: "First thought" }),
  JSON.stringify({ type: "tool_call", tool: "Read", input: { path: "/etc/passwd" } }),
  JSON.stringify({ type: "tool_result", tool: "Read", output: "..." }),
  JSON.stringify({ type: "assistant_message", text: "Final answer goes here." }),
  JSON.stringify({ type: "usage", usage: { input: 1000, output: 200, cacheRead: 0, cacheWrite: 0 } }),
].join("\n");

describe("extractFinalAssistantText", () => {
  it("returns the last assistant_message text", () => {
    expect(extractFinalAssistantText(sampleJsonl)).toBe("Final answer goes here.");
  });

  it("returns empty string for empty input", () => {
    expect(extractFinalAssistantText("")).toBe("");
  });

  it("tolerates malformed lines", () => {
    const mixed = `${sampleJsonl}\nnot-json-at-all\n`;
    expect(extractFinalAssistantText(mixed)).toBe("Final answer goes here.");
  });
});

describe("parseUsageTotals", () => {
  it("sums usage across lines", () => {
    const u = parseUsageTotals(sampleJsonl);
    expect(u.input).toBe(1000);
    expect(u.output).toBe(200);
  });

  it("returns zeros when no usage lines present", () => {
    expect(parseUsageTotals("")).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  });
});
