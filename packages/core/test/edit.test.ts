import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyEdit, EditError, formatLiteral, planOverride, planRemove, planSet, type Literal } from "../src/libconfig/edit.js";
import { parseLibconfig } from "../src/libconfig/parse.js";
import { lookup, type Scalar } from "../src/libconfig/tree.js";
import { tree } from "./helpers.js";

const read = (f: string) => readFileSync(f, "utf8");

/** Applies a set or remove to a file and returns the new text. */
function change(text: string, path: string, literal?: Literal, extra: Record<string, string> = {}): string {
  const root = tree({ "main.conf": text, ...extra });
  const file = join(root, "main.conf");
  const doc = parseLibconfig(file);
  const edit = literal ? planSet(doc, path, literal, read) : planRemove(doc, path, read);
  const after = applyEdit(read(edit.file), edit);
  writeFileSync(edit.file, after);
  parseLibconfig(file); // must still parse
  return after;
}

describe("libconfig edits", () => {
  it("formats literals in libconfig syntax", () => {
    expect(formatLiteral({ type: "float", value: 50 })).toBe("50.0");
    expect(formatLiteral({ type: "int64", value: 1000 })).toBe("1000L");
    expect(formatLiteral({ type: "string", value: 'a"b\\c\n' })).toBe('"a\\"b\\\\c\\n"');
    expect(formatLiteral({ type: "array", items: [{ type: "string", value: "x" }, { type: "string", value: "y" }] })).toBe('["x", "y"]');
    expect(() => formatLiteral({ type: "int", value: 3e9 })).toThrow(EditError);
  });

  it("replaces only the value bytes", () => {
    const text = 'a = 1;   # one\n// keep\nb : "x" "y" ;\n';
    expect(change(text, "a", { type: "int", value: 2 })).toBe('a = 2;   # one\n// keep\nb : "x" "y" ;\n');
    expect(change(text, "b", { type: "string", value: "z" })).toBe('a = 1;   # one\n// keep\nb : "z" ;\n');
  });

  it("adds settings in the style and indentation of their siblings", () => {
    const text = "g:\n{\n\tx : 1,\n\ty : 2,\n};\n";
    expect(change(text, "g.z", { type: "bool", value: true })).toBe("g:\n{\n\tx : 1,\n\ty : 2,\n\tz: true,\n};\n");
    expect(change("g = { a = 1; };\n", "g.b", { type: "int", value: 2 })).toBe("g = { a = 1; b = 2; };\n");
    expect(change("a = 1;", "b", { type: "int", value: 2 })).toBe("a = 1;\nb = 2;\n");
    expect(change("x = 1;\ng:\n{\n    a = 1;\n};\n", "g.h.k", { type: "int", value: 3 })).toBe(
      "x = 1;\ng:\n{\n    a = 1;\n    h: { k = 3; };\n};\n",
    );
    expect(change("g:\n{\n};\n", "g.a", { type: "int", value: 1 })).toBe("g:\n{\n  a = 1;\n};\n");
  });

  it("removes settings with their whole line and trailing comment", () => {
    const text = "a = 1;\nb = 2; # the b\nc = 3; d = 4;\n";
    expect(change(text, "b")).toBe("a = 1;\nc = 3; d = 4;\n");
    expect(change(text, "c")).toBe("a = 1;\nb = 2; # the b\nd = 4;\n");
    expect(change("g: { a = 1; b = 2; };\n", "g.a")).toBe("g: { b = 2; };\n");
  });

  it("edits overrides entries and settings in included files", () => {
    const text = 'overrides: ( { name = ["h1"]; verbose = true; } );\n@include "inc.conf"\n';
    expect(change(text, "overrides.[0].verbose", { type: "bool", value: false }, { "inc.conf": "x = 1;\n" })).toContain("verbose = false;");
    const root = tree({ "main.conf": 'a = 1;\n@include "inc.conf"\n', "inc.conf": "g: { x = 1; };\n" });
    const doc = parseLibconfig(join(root, "main.conf"));
    const edit = planSet(doc, "g.x", { type: "int", value: 5 }, read);
    expect(edit.file).toBe(join(root, "inc.conf"));
    expect(applyEdit(read(edit.file), edit)).toBe("g: { x = 5; };\n");
  });

  it("refuses edits that would not make sense", () => {
    const doc = parseLibconfig(join(tree({ "m.conf": "g: { a = 1; };\nl = (1, 2);\n" }), "m.conf"));
    expect(() => planSet(doc, "g", { type: "int", value: 1 }, read)).toThrow(/group/);
    expect(() => planSet(doc, "l.[5]", { type: "int", value: 1 }, read)).toThrow(EditError);
    expect(() => planRemove(doc, "nope", read)).toThrow(/not set/);
  });

  it("keeps secrets out of the plan for other settings", () => {
    const root = tree({ "m.conf": 'db: { password = "pw-xyz"; port = 1; };\n' });
    const doc = parseLibconfig(join(root, "m.conf"));
    const edit = planSet(doc, "db.port", { type: "int", value: 2 }, read);
    expect(JSON.stringify(edit)).not.toContain("pw-xyz");
    const after = applyEdit(read(edit.file), edit);
    expect(after).toContain('password = "pw-xyz"'); // untouched bytes stay
    const v = lookup(parseLibconfig(join(root, "m.conf")).root, "db.port") as Scalar;
    expect(v.value).toBe(1); // planning alone does not write
  });

  it("sets values for some hosts through overrides", () => {
    const over = (text: string, hosts: string[], path: string, literal: Literal) => {
      const root = tree({ "m.conf": text });
      const file = join(root, "m.conf");
      const edit = planOverride(parseLibconfig(file), hosts, path, literal, read);
      const after = applyEdit(read(file), edit);
      writeFileSync(file, after);
      parseLibconfig(file);
      return after;
    };
    const t = { type: "bool", value: true } as const;
    expect(over("a = 1;\n", ["h1"], "verbose", t)).toBe('a = 1;\noverrides:\n(\n  { name = ["h1"]; verbose = true; }\n);\n');
    expect(over('overrides:\n(\n\t{\n\t\tname = ["h2", "h1"];\n\t\tx = 1;\n\t}\n);\n', ["h1", "h2"], "plugins.wms.disabled", t)).toBe(
      'overrides:\n(\n\t{\n\t\tname = ["h2", "h1"];\n\t\tx = 1;\n\t\tplugins: { wms: { disabled = true; }; };\n\t}\n);\n',
    );
    expect(over('overrides:\n(\n\t{ name = ["h2"]; x = 1; }\n);\n', ["h1"], "verbose", t)).toBe(
      'overrides:\n(\n\t{ name = ["h2"]; x = 1; },\n\t{ name = ["h1"]; verbose = true; }\n);\n',
    );
    expect(over("overrides = ();\n", ["h1"], "verbose", t)).toBe('overrides = (\n  { name = ["h1"]; verbose = true; }\n);\n');
  });
});
