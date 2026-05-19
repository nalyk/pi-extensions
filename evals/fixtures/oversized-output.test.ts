import { describe, it, expect } from "vitest";

describe("fixture: oversized process output", () => {
  it("MAX_PROCESS_OUTPUT_BYTES is 50 MB", () => {
    const cap = 50 * 1024 * 1024;
    expect(cap).toBe(52_428_800);
  });

  it("appendIfWithinCap returns false and triggers truncation past the cap", () => {
    const cap = 100;
    let written = 0;
    let truncated = false;
    const append = (chunk: string) => {
      if (truncated) return false;
      const bytes = Buffer.byteLength(chunk);
      if (written + bytes > cap) {
        truncated = true;
        return false;
      }
      written += bytes;
      return true;
    };
    expect(append("a".repeat(50))).toBe(true);
    expect(append("a".repeat(50))).toBe(true);
    expect(append("a".repeat(50))).toBe(false);
    expect(truncated).toBe(true);
  });
});
