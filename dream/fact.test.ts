import { describe, it, expect } from "vitest";
import { parseFactFile, serializeFact, type MemoryFact } from "./fact";

const SAMPLE = `---
id: fact-001
type: preference
created: 2026-05-18T10:00:00Z
updated: 2026-05-18T10:00:00Z
source_sessions: ["sess-abc"]
confidence: 0.8
reviewed_at: 2026-05-18T10:00:00Z
---
User prefers tabs over spaces for indentation.`;

describe("parseFactFile", () => {
  it("parses well-formed fact files", () => {
    const f = parseFactFile(SAMPLE);
    expect(f).not.toBeNull();
    expect(f?.id).toBe("fact-001");
    expect(f?.type).toBe("preference");
    expect(f?.text).toContain("tabs over spaces");
  });

  it("returns null when frontmatter is missing", () => {
    expect(parseFactFile("just body")).toBeNull();
  });

  it("returns null when required field is missing", () => {
    expect(parseFactFile("---\nid: a\n---\nbody")).toBeNull();
  });

  it("rejects unknown type", () => {
    const txt = SAMPLE.replace("preference", "magical");
    expect(parseFactFile(txt)).toBeNull();
  });

  it("clamps confidence to [0,1]", () => {
    const txt = SAMPLE.replace("confidence: 0.8", "confidence: 5");
    expect(parseFactFile(txt)?.confidence).toBe(1);
  });
});

describe("serializeFact", () => {
  it("roundtrips through parseFactFile", () => {
    const f = parseFactFile(SAMPLE)!;
    const out = serializeFact(f);
    expect(parseFactFile(out)).toEqual(f);
  });
});
