import { describe, it, expect } from "vitest";
import { selectEvictionVictims } from "./evict";

describe("selectEvictionVictims", () => {
  it("returns nothing when under cap", () => {
    const r = selectEvictionVictims(
      [
        { name: "a.md", mtime: 1, bytes: 100 },
        { name: "b.md", mtime: 2, bytes: 100 },
      ],
      { maxTopics: 10, maxTotalBytes: 1000 },
    );
    expect(r).toEqual([]);
  });
  it("evicts oldest mtime when over topic cap", () => {
    const r = selectEvictionVictims(
      [
        { name: "a.md", mtime: 1, bytes: 10 },
        { name: "b.md", mtime: 2, bytes: 10 },
        { name: "c.md", mtime: 3, bytes: 10 },
      ],
      { maxTopics: 2, maxTotalBytes: 1000 },
    );
    expect(r).toEqual(["a.md"]);
  });
  it("evicts by mtime when over byte cap", () => {
    const r = selectEvictionVictims(
      [
        { name: "a.md", mtime: 1, bytes: 60 },
        { name: "b.md", mtime: 2, bytes: 60 },
      ],
      { maxTopics: 10, maxTotalBytes: 100 },
    );
    expect(r).toEqual(["a.md"]);
  });
});
