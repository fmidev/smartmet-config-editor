import { describe, expect, it } from "vitest";
import { toLiteral } from "../src/views/Settings";

describe("typed values from the settings form", () => {
  it("follows the schema type", () => {
    expect(toLiteral("float", "50")).toEqual({ type: "float", value: 50 });
    expect(toLiteral("int64", "1000")).toEqual({ type: "int64", value: 1000 });
    expect(toLiteral("string", '"a b"')).toEqual({ type: "string", value: "a b" });
    expect(toLiteral("string", "a b")).toEqual({ type: "string", value: "a b" });
    expect(toLiteral("bool", "TRUE")).toEqual({ type: "bool", value: true });
    expect(() => toLiteral("int", "1.5")).toThrow(/integer/);
  });

  it("guesses for settings without a single type", () => {
    expect(toLiteral("oneOf", '["a", "b"]')).toEqual({ type: "array", items: [{ type: "string", value: "a" }, { type: "string", value: "b" }] });
    expect(toLiteral(undefined, "12")).toEqual({ type: "int", value: 12 });
    expect(toLiteral(undefined, "12", '"x"')).toEqual({ type: "string", value: "12" });
  });
});
