import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseLibconfig } from "../src/libconfig/parse.js";
import { SchemaRegistry } from "../src/schema/load.js";
import type { GroupNode, Schema } from "../src/schema/types.js";
import { durationSeconds, validate } from "../src/schema/validate.js";
import { tree } from "./helpers.js";

const base: Schema = {
  schema: "smartmet-config-schema/1",
  module: "base",
  format: "libconfig",
  root: {
    type: "group",
    settings: {
      verbose: { type: "bool", default: false, hostOverride: true },
      port: { type: "int", default: 8080, min: 1, max: 65535, rangeLevel: "error" },
      old: { type: "int", removed: "use new" },
      overrides: { type: "overrides" },
    },
  },
};

const engine: Schema = {
  schema: "smartmet-config-schema/1",
  module: "engines.example",
  format: "libconfig",
  extends: ["base"],
  defs: {
    producer: {
      type: "group",
      additional: "error",
      settings: {
        directory: { type: "string", mandatory: true },
        maxdistance: { type: "float", default: -1.0 },
        update_interval: { type: "string", format: "duration", minSeconds: 60, rangeLevel: "error", default: "PT1H" },
        alias: { type: "oneOf", options: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
      },
    },
  },
  root: {
    type: "group",
    settings: {
      producers: { type: "array", mandatory: true, items: { type: "string" } },
      cache: { type: "group", settings: { size: { type: "int64", default: 0 }, count: { type: "int", default: 10 } } },
      mode: { type: "string", enum: ["fast", "slow"], default: "fast" },
    },
    named: { namesFrom: "producers", node: { $ref: "producer" } },
  },
};

function run(text: string) {
  const registry = new SchemaRegistry();
  registry.add(base);
  registry.add(engine);
  const entry = registry.get("engines.example")!;
  const doc = parseLibconfig(join(tree({ "e.conf": text }), "e.conf"));
  return validate(doc, entry.schema, entry.defs).map((i) => `${i.level} ${i.rule} ${i.path}: ${i.message}`);
}

describe("schema validation", () => {
  it("accepts a valid configuration and reports the defaults used", () => {
    const issues = run(`
      producers = ["a"];
      a: { directory = "/data/a"; maxdistance = 50.0; alias = ["x", "y"]; };
      cache: { size = 1000L; count = 5; };
      mode = "slow"; verbose = true; port = 80;`);
    expect(issues).toEqual([]);
  });

  it("reports libconfig type mismatches as errors with a hint", () => {
    const issues = run(`producers = ["a"]; a: { directory = "/d"; maxdistance = 50; }; cache: { size = 1000; };`);
    expect(issues).toContainEqual(expect.stringMatching(/^error setting-type a\.maxdistance: .*decimal point/));
    expect(issues).toContainEqual(expect.stringMatching(/^error setting-type cache\.size: .*L suffix/));
  });

  it("checks values, ranges, durations and oneOf", () => {
    const issues = run(`producers = ["a"]; a: { directory = "/d"; update_interval = "30s"; alias = 5; }; mode = "medium"; port = 0;`);
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^error setting-range a\.update_interval: .*shorter than 60/),
        expect.stringMatching(/^error setting-type a\.alias: .*a string or an array/),
        expect.stringMatching(/^error setting-value mode: .*not one of "fast", "slow"/),
        expect.stringMatching(/^error setting-range port: .*below the minimum 1/),
      ]),
    );
  });

  it("reports missing, unknown, misspelt, orphan and removed settings", () => {
    const issues = run(`producers = ["a", "b"]; a: { dirctory = "/d"; }; c: { directory = "/c"; }; old = 1; modes = "fast";`);
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^error missing-setting b: settings for b, listed in producers, are missing/),
        expect.stringMatching(/^error missing-setting a\.directory: .*mandatory/),
        expect.stringMatching(/^error unknown-setting a\.dirctory: .*did you mean directory\?/),
        expect.stringMatching(/^warning unknown-setting c: .*producers does not list it/),
        expect.stringMatching(/^warning removed-setting old: .*use new/),
        expect.stringMatching(/^warning unknown-setting modes: .*did you mean mode\?/),
      ]),
    );
  });

  it("reports defaults once per absent group and never inside repeated elements", () => {
    const issues = run(`producers = ["a"]; a: { directory = "/d"; };`).filter((i) => i.includes("default-used")).sort();
    expect(issues).toEqual([
      expect.stringMatching(/cache is not set; .*defaults of its 2 setting/),
      expect.stringMatching(/mode is not set; .*default "fast"/),
      expect.stringMatching(/port is not set; .*default 8080/),
      expect.stringMatching(/verbose is not set; .*default false/),
    ]);
  });

  it("accepts host overrides only for host-specific settings", () => {
    const issues = run(`producers = []; overrides: ( { name = ["h1"]; verbose = true; port = 81; nonsense = 1; } );`);
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^warning override-ignored overrides\.\[0\]\.port: .*no effect/),
        expect.stringMatching(/^warning unknown-setting overrides\.\[0\]\.nonsense/),
      ]),
    );
    expect(issues.some((i) => i.includes("overrides.[0].verbose"))).toBe(false);
  });

  it("parses durations as macgyver does", () => {
    expect(durationSeconds("PT1H")).toBe(3600);
    expect(durationSeconds("P1DT30M")).toBe(88200);
    expect(durationSeconds("90")).toBe(5400); // minutes by default
    expect(durationSeconds("2h")).toBe(7200);
    expect(durationSeconds("1x")).toBeUndefined();
  });
});

describe("grid-files format schemas", () => {
  const schema: Schema = {
    schema: "smartmet-config-schema/1",
    module: "engines.gridlike",
    format: "gridconf",
    root: {
      type: "group",
      settings: {
        smartmet: {
          type: "group",
          settings: {
            engine: {
              type: "group",
              settings: {
                grid: {
                  type: "group",
                  settings: {
                    enabled: { type: "bool", default: true },
                    port: { type: "int", mandatory: true },
                    ratio: { type: "float", default: 1.0 },
                    name: { type: "string" },
                    files: { type: "array", items: { type: "string" } },
                  },
                },
              },
            },
          },
        },
      },
    },
  };

  it("checks grid-files values: quoted numbers fail, case-insensitive names, arrays", async () => {
    const { parseGridConfig } = await import("../src/gridconf/parse.js");
    const { gridToDocument } = await import("../src/gridconf/tree.js");
    const root = tree({
      "g.cfg": `PORT_VAR = "8200"
smartmet : { engine : { grid : {
  Enabled = "true"
  port = $(PORT_VAR)
  ratio = 2
  name = 1234
  files = [ "a", "b" ]
  extra = 1
} } }
`,
    });
    const g = parseGridConfig(join(root, "g.cfg"));
    const doc = gridToDocument(g);
    const registry = new SchemaRegistry();
    registry.add(schema);
    const entry = registry.get("engines.gridlike")!;
    const issues = validate(doc, entry.schema, entry.defs).map((i) => `${i.level} ${i.rule} ${i.path}`);
    expect(issues).toEqual(["error setting-type smartmet.engine.grid.Enabled", "warning unknown-setting smartmet.engine.grid.extra"]);
  });

  it("words grid-files type errors without libconfig syntax advice", async () => {
    const { parseGridConfig } = await import("../src/gridconf/parse.js");
    const { gridToDocument } = await import("../src/gridconf/tree.js");
    const root = tree({ "g.cfg": `smartmet : { engine : { grid : {\n  big = "100"\n  ratio = "2"\n} } }\n` });
    const withBig: Schema = structuredClone(schema);
    const grid = (((withBig.root.settings!.smartmet as GroupNode).settings!.engine as GroupNode).settings!.grid as GroupNode).settings!;
    grid.big = { type: "int64" };
    const registry = new SchemaRegistry();
    registry.add(withBig);
    const entry = registry.get("engines.gridlike")!;
    const messages = validate(gridToDocument(parseGridConfig(join(root, "g.cfg"))), entry.schema, entry.defs)
      .filter((i) => i.rule === "setting-type")
      .map((i) => i.message);
    expect(messages).toHaveLength(2);
    for (const m of messages) {
      expect(m).not.toMatch(/suffix|1000L|decimal point/);
      expect(m).toMatch(/refuses quoted numbers/);
    }
  });
});

describe("references to other modules", () => {
  it("reports names the referenced module does not define", () => {
    const schema: Schema = {
      schema: "smartmet-config-schema/1",
      module: "plugins.p",
      format: "libconfig",
      root: {
        type: "group",
        settings: {
          producer: { type: "string", refersTo: { module: "engines.querydata", names: "producers", aliases: "alias", allow: ["default"] } },
          list: { type: "array", items: { type: "string", refersTo: { module: "engines.querydata", names: "producers", ignoreCase: true } } },
        },
      },
    };
    const doc = parseLibconfig(join(tree({ "p.conf": 'producer = "pal";\nlist = ["ECMWF", "nope"];\n' }), "p.conf"));
    const resolver = () => new Set(["ecmwf", "pal_skandinavia", "pal"]);
    expect(validate(doc, schema, {}, resolver).map((i) => `${i.rule} ${i.path}`)).toEqual(["unknown-reference list.[1]"]);
    expect(validate(doc, schema, {}, () => undefined)).toEqual([]);
  });
});

describe("mandatory settings in optional groups", () => {
  it("are required only when the group is given", () => {
    const schema: Schema = {
      schema: "smartmet-config-schema/1",
      module: "m",
      format: "libconfig",
      root: { type: "group", settings: { g: { type: "group", settings: { a: { type: "int", mandatory: true }, b: { type: "int", default: 1 } } } } },
    };
    const run2 = (text: string) => validate(parseLibconfig(join(tree({ "m.conf": text }), "m.conf")), schema, {}).map((i) => `${i.rule} ${i.path}`);
    expect(run2("x = 1;")).toEqual(["unknown-setting x", "default-used g"]);
    expect(run2("g: { b = 2; };")).toEqual(["missing-setting g.a"]);
  });
});

describe("paths relative to the configuration", () => {
  it("reports files missing from the checkout", async () => {
    const { existsSync } = await import("node:fs");
    const schema: Schema = {
      schema: "smartmet-config-schema/1",
      module: "m",
      format: "libconfig",
      root: { type: "group", settings: { a: { type: "string", format: "path", pathBase: "file-dir" }, b: { type: "string", format: "path", pathBase: "host" } } },
    };
    const root = tree({ "m.conf": 'a = "sub/x.conf";\nb = "/nowhere";\n', "sub/y.conf": "" });
    const issues = validate(parseLibconfig(join(root, "m.conf")), schema, {}, undefined, existsSync);
    expect(issues.map((i) => `${i.rule} ${i.path}`)).toEqual(["missing-path a"]);
  });
});
