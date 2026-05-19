import { describe, it, expect } from "vitest";
import { decide, PROFILES, type Profile } from "./profiles";

describe("permission profiles", () => {
  it("read-only allows Read/Grep/Glob/Ls", () => {
    for (const t of ["Read", "Grep", "Glob", "LS"]) {
      expect(decide(t, {}, "read-only").type).toBe("allow");
    }
  });

  it("read-only denies Write/Edit/Bash", () => {
    expect(decide("Write", { path: "/tmp/a" }, "read-only").type).toBe("deny");
    expect(decide("Edit", { path: "/tmp/a" }, "read-only").type).toBe("deny");
    expect(decide("Bash", { command: "ls" }, "read-only").type).toBe("deny");
  });

  it("workspace-write allows Write to paths inside cwd but denies network shells", () => {
    expect(decide("Write", { path: "src/x.ts" }, "workspace-write").type).toBe("allow");
    expect(decide("Bash", { command: "curl https://example.com" }, "workspace-write").type).toBe("draft");
  });

  it("danger allows everything", () => {
    expect(decide("Bash", { command: "rm -rf /" }, "danger").type).toBe("allow");
  });

  it("decide returns a structured reason on deny", () => {
    const d = decide("Bash", { command: "ls" }, "read-only");
    expect(d.type).toBe("deny");
    if (d.type === "deny") {
      expect(d.reason).toMatch(/read-only profile/i);
    }
  });

  it("PROFILES enumerates all three names", () => {
    expect(PROFILES).toEqual(["read-only", "workspace-write", "danger"]);
  });
});
