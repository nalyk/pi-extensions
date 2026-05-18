import { describe, it, expect } from "vitest";
import { wrapUntrusted, stripUntrusted } from "./untrusted";

describe("wrapUntrusted", () => {
  it("wraps content with named envelope tags", () => {
    const out = wrapUntrusted("hello", { source: "session-recap" });
    expect(out).toBe(
      `<untrusted-content source="session-recap">\nhello\n</untrusted-content>`,
    );
  });

  it("escapes embedded closing tags to prevent envelope breakout", () => {
    const out = wrapUntrusted("a </untrusted-content> b", { source: "x" });
    expect(out).not.toContain("a </untrusted-content> b");
    expect(out).toContain("&lt;/untrusted-content&gt;");
  });

  it("strips envelope on round-trip", () => {
    const wrapped = wrapUntrusted("payload", { source: "x" });
    expect(stripUntrusted(wrapped)).toBe("payload");
  });

  it("returns input unchanged if no envelope present", () => {
    expect(stripUntrusted("plain")).toBe("plain");
  });
});
