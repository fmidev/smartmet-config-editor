import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseGridConfig } from "../src/gridconf/parse.js";
import { parseEngineProducers, parseLoaderProducers } from "../src/gridconf/producers.js";
import { ParseError } from "../src/libconfig/parse.js";
import { Secret } from "../src/secrets.js";
import { tree } from "./helpers.js";

describe("grid-files configuration", () => {
  const root = tree({
    "engines/grid-engine.conf": `
@ifdef ENV_FILE
  @include "$(ENV_FILE)"
@else
  @include "%(DIR)/grid-engine/base.conf"
@endif
smartmet :
{
  engine :
  {
    grid :
    {
      producerFile = "$(PRODUCER_FILE)"   # comment
      luaFiles = [ "%(DIR)/a.lua", "%(DIR)/b.lua" ]
      redis : { password = "pw-789" ; }
    }
  }
}
`,
    "engines/grid-engine/base.conf": `
CONFIG_DIR = "%(DIR)"
PRODUCER_FILE = "$(CONFIG_DIR)/producers.csv"
`,
  });
  const file = join(root, "engines/grid-engine.conf");

  it("expands %(DIR) per file and strips the quotes of variable values", () => {
    const g = parseGridConfig(file);
    const a = g.get("smartmet.engine.grid.producerFile")!;
    expect(g.value(a)).toBe(join(root, "engines/grid-engine/producers.csv"));
    expect(g.value(g.get("smartmet.engine.grid.luaFiles.1")!)).toBe(join(root, "engines/b.lua"));
    expect(g.files).toHaveLength(2);
    expect(g.includes[0].target).toBe(join(root, "engines/grid-engine/base.conf"));
  });

  it("takes the @ifdef branch when the variable is in the environment", () => {
    expect(() => parseGridConfig(file, { env: { ENV_FILE: "/nonexistent/env.cfg" } })).toThrow(ParseError);
  });

  it("redacts secrets", () => {
    const g = parseGridConfig(file);
    expect(g.get("smartmet.engine.grid.redis.password")!.value).toBeInstanceOf(Secret);
    expect(JSON.stringify(g.attributes)).not.toContain("pw-789");
  });

  it("reports unknown variables with their name", () => {
    const r = tree({ "a.cfg": '@include "$(MISSING)/x.cfg"\n' });
    try {
      parseGridConfig(join(r, "a.cfg"));
      expect.unreachable();
    } catch (e) {
      expect(e).toMatchObject({ code: "unknown-variable", detail: "MISSING" });
    }
  });
});

describe("producer lists", () => {
  it("reads engine lists with concatenation producers", () => {
    const p = parseEngineProducers("p.csv", "# c\nNOWCAST:1;FORECAST:1\n\nFORECAST:1\nmodel:7\n");
    expect(p.map((x) => [x.name, x.geometry, x.primary, x.loc.line])).toEqual([
      ["NOWCAST", "1", true, 2],
      ["FORECAST", "1", false, 2],
      ["FORECAST", "1", true, 4],
      ["MODEL", "7", true, 5],
    ]);
  });

  it("reads loader lists with alias names", () => {
    expect(parseLoaderProducers("p.cfg", "A;0;4;2\nB,BMTA;1;2;1\n#C;1\n").map((x) => x.name)).toEqual(["A", "B", "BMTA"]);
  });
});
