import { describe, it, expect } from "vitest";
import { createDraftRegistry } from "../_lib";
import { publishDraftRegistry, readDraftRegistry } from "./registry-host";

describe("draft registry host slot", () => {
  it("publishes and reads back the same instance", () => {
    const host = {};
    const r = createDraftRegistry();
    publishDraftRegistry(host, r);
    expect(readDraftRegistry(host)).toBe(r);
  });

  it("returns undefined when no registry was published", () => {
    expect(readDraftRegistry({})).toBeUndefined();
  });
});
