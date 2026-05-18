import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { withFileLock } from "./lock";

describe("withFileLock", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "lock-test-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("serializes two concurrent critical sections", async () => {
    const lockPath = join(dir, "snap.lock");
    const events: string[] = [];
    const a = withFileLock(lockPath, async () => {
      events.push("a-start");
      await new Promise((r) => setTimeout(r, 50));
      events.push("a-end");
    });
    const b = withFileLock(lockPath, async () => {
      events.push("b-start");
      events.push("b-end");
    });
    await Promise.all([a, b]);
    expect(events).toEqual(["a-start", "a-end", "b-start", "b-end"]);
  });

  it("re-throws errors but still releases the lock", async () => {
    const lockPath = join(dir, "snap.lock");
    await expect(withFileLock(lockPath, async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    // second acquisition must succeed
    let ran = false;
    await withFileLock(lockPath, async () => { ran = true; });
    expect(ran).toBe(true);
  });
});
