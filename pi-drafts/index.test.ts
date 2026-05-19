import { describe, it, expect, beforeEach } from "vitest";
import { createFakePi } from "../evals/harness";
import draftsExt from "./index";
import { readDraftRegistry } from "./registry-host";

describe("pi-drafts extension", () => {
  let pi: ReturnType<typeof createFakePi>;

  beforeEach(() => {
    pi = createFakePi();
    draftsExt(pi);
  });

  it("publishes a registry on load", () => {
    expect(readDraftRegistry(pi)).toBeDefined();
  });

  it("/draft list with no drafts prints empty state", async () => {
    const cmd = (pi._registered.commands.get("draft") as any).handler;
    let captured = "";
    await cmd("list", {
      hasUI: false,
      ui: { notify: (s: string) => { captured = s; } },
    });
    expect(captured.length === 0 || captured.toLowerCase().includes("no drafts")).toBe(true);
  });

  it("/accept <bogus-token> reports unknown token", async () => {
    const cmd = (pi._registered.commands.get("accept") as any).handler;
    let captured = "";
    await cmd("not-a-real-token", {
      hasUI: true,
      ui: { notify: (s: string) => { captured = s; } },
    });
    expect(captured.toLowerCase()).toMatch(/unknown|expired/);
  });
});
