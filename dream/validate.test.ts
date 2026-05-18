import { describe, it, expect } from "vitest";
import { validateDreamOutput } from "./validate";

const GOOD = [
  '<file path="prefs.md">',
  "---",
  "id: f1",
  "type: preference",
  "created: 2026-05-18T00:00:00Z",
  "updated: 2026-05-18T00:00:00Z",
  "source_sessions: [\"s1\"]",
  "confidence: 0.7",
  "reviewed_at: 2026-05-18T00:00:00Z",
  "---",
  "User prefers tabs.",
  "</file>",
].join("\n");

describe("validateDreamOutput", () => {
  it("returns parsed facts on valid output", () => {
    const r = validateDreamOutput(GOOD);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.facts).toHaveLength(1);
  });
  it("rejects output with path traversal", () => {
    const bad = GOOD.replace('path="prefs.md"', 'path="../../etc/passwd"');
    const r = validateDreamOutput(bad);
    expect(r.ok).toBe(false);
  });
  it("rejects files with invalid frontmatter", () => {
    const bad = GOOD.replace("type: preference", "type: nope");
    expect(validateDreamOutput(bad).ok).toBe(false);
  });
  it("rejects when zero files extracted", () => {
    expect(validateDreamOutput("no files here").ok).toBe(false);
  });
});
