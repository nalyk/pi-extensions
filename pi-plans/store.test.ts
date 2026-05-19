import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPlanStore } from "./store";

describe("plan store", () => {
  let dir: string;
  let store: ReturnType<typeof createPlanStore>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pi-plans-"));
    store = createPlanStore({ root: dir });
  });

  it("writePlan creates an active plan file with versioned name", async () => {
    const meta = await store.writePlan({
      title: "Test plan",
      objective: "Test objective",
      body: "## Section\nbody text",
    });
    expect(meta.id).toMatch(/^\d{4}-\d{2}-\d{2}-/);
    const contents = readFileSync(join(dir, "active", `${meta.id}.md`), "utf8");
    expect(contents).toContain("# Plan: Test plan");
    expect(contents).toContain("body text");
  });

  it("listActive returns all active plan ids", async () => {
    await store.writePlan({ title: "a", objective: "a", body: "" });
    await store.writePlan({ title: "b", objective: "b", body: "" });
    const active = await store.listActive();
    expect(active).toHaveLength(2);
  });

  it("archive moves the plan to plans/archived/<id>.md", async () => {
    const meta = await store.writePlan({ title: "x", objective: "x", body: "" });
    await store.archive(meta.id);
    const active = await store.listActive();
    expect(active.find((p) => p.id === meta.id)).toBeUndefined();
  });

  it("readPlan returns the file body", async () => {
    const meta = await store.writePlan({ title: "y", objective: "y", body: "hello body" });
    const body = await store.readPlan(meta.id);
    expect(body).toContain("hello body");
  });

  it("cleans up tmp dir", () => {
    rmSync(dir, { recursive: true, force: true });
  });
});
