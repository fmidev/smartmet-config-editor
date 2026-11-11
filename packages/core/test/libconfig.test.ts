import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ParseError, parseLibconfig } from "../src/libconfig/parse.js";
import { lookup, type Scalar } from "../src/libconfig/tree.js";
import { Secret } from "../src/secrets.js";
import { tree } from "./helpers.js";

// The expected behaviour was established with the libconfig 1.7.3 C library itself.

function parse(text: string, extra: Record<string, string> = {}) {
  const root = tree({ "main.conf": text, ...extra });
  return parseLibconfig(join(root, "main.conf"));
}

function scalar(text: string, path: string): Scalar {
  const v = lookup(parse(text).root, path);
  if (v?.kind !== "scalar") throw new Error(`${path} is not a scalar`);
  return v;
}

function error(text: string, extra: Record<string, string> = {}): ParseError {
  try {
    parse(text, extra);
  } catch (e) {
    if (e instanceof ParseError) return e;
    throw e;
  }
  throw new Error("expected a parse error");
}

describe("libconfig parser", () => {
  it("resolves nested includes against the include directory, not the including file", () => {
    const doc = parse('a = 1;\n@include "sub/b.conf"\n', {
      "sub/b.conf": 'b = 2;\n@include "c.conf"\n',
      "c.conf": "c = 3;\n",
      "sub/c.conf": "c = 4;\n",
    });
    expect((lookup(doc.root, "c") as Scalar).value).toBe(3);
    expect(doc.includes.map((i) => i.target.split("/").slice(-2).join("/"))).toEqual(["sub/b.conf", expect.stringMatching(/c\.conf$/)]);
  });

  it("does not glob include names", () => {
    expect(error('@include "sub/*.conf"\n', { "sub/a.conf": "a = 1;" }).message).toBe("cannot open include file");
  });

  it("rejects duplicate names and mixed arrays like libconfig", () => {
    expect(error("x = 1;\nx = 2;\n")).toMatchObject({ message: "duplicate setting name", loc: { line: 2 } });
    expect(error('a = [1, "x"];').message).toBe("mismatched element type in array");
    expect(error("a = [1, 2.0];").message).toBe("mismatched element type in array");
  });

  it("reads scalar types", () => {
    expect(scalar("x = 0x10;", "x")).toMatchObject({ type: "int", value: 16 });
    expect(scalar("x = 5L;", "x")).toMatchObject({ type: "int64", value: 5 });
    expect(scalar("x = 3000000000;", "x")).toMatchObject({ type: "int64", value: 3000000000 });
    expect(scalar("x = .5;", "x")).toMatchObject({ type: "float", value: 0.5 });
    expect(scalar("x = 1.;", "x")).toMatchObject({ type: "float", value: 1 });
    expect(scalar("x = -1.5e-3;", "x")).toMatchObject({ type: "float", value: -0.0015 });
    expect(scalar("x = +3;", "x")).toMatchObject({ type: "int", value: 3 });
    expect(scalar("x = TRUE;", "x")).toMatchObject({ type: "bool", value: true });
    expect(scalar('x = "a" "b";', "x")).toMatchObject({ type: "string", value: "ab" });
  });

  it("handles escapes, keeping unknown ones verbatim", () => {
    expect(scalar('a = "x\\ty\\x41";', "a").value).toBe("x\tyA");
    expect(scalar('a = "x\\.y\\q";', "a").value).toBe("x\\.y\\q");
  });

  it("accepts optional separators, trailing commas and empty containers", () => {
    const doc = parse('g : { a = 1 } ;\nl = ( 1, "x", { q = 1; }, );\nk-a = 1\nm = 2\ne = []; f = (); h = {};\n');
    expect(lookup(doc.root, "l.[2].q")).toMatchObject({ value: 1 });
    expect(lookup(doc.root, "k-a")).toMatchObject({ value: 1 });
    expect(lookup(doc.root, "e")).toMatchObject({ kind: "array", items: [] });
  });

  it("records comments, marking trailing ones", () => {
    const doc = parse("# header\nlimit = 200; # never more than 100\n/* block\n */ x = 1;\n");
    expect(doc.comments.map((c) => [c.loc.line, c.trailing])).toEqual([
      [1, false],
      [2, true],
      [3, false],
    ]);
    expect(lookup(doc.root, "x")?.loc.line).toBe(4);
  });

  it("redacts secrets while parsing", () => {
    const doc = parse(
      'db: { user = "u1"; password = "pw-123"; port = 5432; };\nurl = "postgresql://u:pw-456@host/db";\napikeys = ["k1", "k2"];\nplain = "x";\n',
    );
    for (const path of ["db.user", "db.password", "url", "apikeys.[0]"])
      expect((lookup(doc.root, path) as Scalar).value).toBeInstanceOf(Secret);
    expect((lookup(doc.root, "db.port") as Scalar).value).toBe(5432);
    expect((lookup(doc.root, "plain") as Scalar).value).toBe("x");
    expect(JSON.stringify(doc)).not.toMatch(/pw-123|pw-456|"u1"|"k1"/);
  });
});
