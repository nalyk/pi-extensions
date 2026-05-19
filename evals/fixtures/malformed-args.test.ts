import { describe, it, expect } from "vitest";
import { Type } from "typebox";
import { Value } from "typebox/value";

describe("fixture: malformed tool arguments", () => {
  it("a TypeBox schema with additionalProperties:false rejects unknown fields", () => {
    const schema = Type.Object(
      { taskListId: Type.String(), description: Type.String() },
      { additionalProperties: false },
    );
    const bad = { taskListId: "abc", description: "x", smuggled: "../../etc/passwd" };
    expect(Value.Check(schema, bad)).toBe(false);
    const errors = [...Value.Errors(schema, bad)];
    expect(errors.length).toBeGreaterThan(0);
  });

  it("required fields cannot be omitted", () => {
    const schema = Type.Object({ id: Type.String() });
    expect(Value.Check(schema, {})).toBe(false);
  });

  it("StringEnum rejects out-of-set values", () => {
    const schema = Type.Object({
      status: Type.Union([
        Type.Literal("pending"),
        Type.Literal("in_progress"),
        Type.Literal("completed"),
      ]),
    });
    expect(Value.Check(schema, { status: "DROP TABLE tasks" })).toBe(false);
  });
});
