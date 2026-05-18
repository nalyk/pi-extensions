import { describe, it, expect } from "vitest";
import { buildConversationText } from "./conversation";

describe("buildConversationText", () => {
  it("keeps head and tail when total exceeds budget", () => {
    const lines = Array.from({ length: 100 }, (_, i) => `line${i}:` + "x".repeat(100));
    const out = buildConversationText(lines, 1000);
    expect(out).toContain("line0:");
    expect(out).toContain("line99:");
    expect(out).toContain("[... truncated");
  });

  it("returns text unchanged when within budget", () => {
    const lines = ["a", "b"];
    expect(buildConversationText(lines, 1000)).toBe("a\nb");
  });
});
