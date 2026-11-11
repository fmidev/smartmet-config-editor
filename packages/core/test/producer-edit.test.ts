import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyEdits, planAddProducer, planRemoveProducer, producerStatus } from "../src/gridconf/producer-edit.js";
import { tree } from "./helpers.js";

describe("grid producer lists", () => {
  const setup = () => {
    const root = tree({ "p.csv": "# served\nNOWCAST:1;FORECAST:1\nFORECAST:1\nOLD:3\n", "p.cfg": "NOWCAST;1;1;1\nFORECAST,FCMTA;1;1;1\nEXTRA;0;4;2" });
    return { engine: [join(root, "p.csv")], loader: [join(root, "p.cfg")] };
  };
  const apply = (files: { engine: string[]; loader: string[] }, edits: ReturnType<typeof planAddProducer>) => {
    const out = new Map<string, string>();
    for (const f of [...files.engine, ...files.loader]) out.set(f, applyEdits(readFileSync(f, "utf8"), edits.filter((e) => e.file === f)));
    return out;
  };

  it("reports which producers are served and loaded", () => {
    const s = producerStatus(setup());
    expect(s.map((p) => `${p.name} ${p.served ? "S" : "-"}${p.loaded ? "L" : "-"}${p.concatOnly ? "c" : ""} ${p.geometries.join()}`)).toEqual([
      "EXTRA -L ",
      "FCMTA -L ",
      "FORECAST SL 1",
      "NOWCAST SL 1",
      "OLD S- 3",
    ]);
  });

  it("adds a producer to both lists, only where missing", () => {
    const files = setup();
    const out = apply(files, planAddProducer(files, "old", ["3", "4"], "1;1;1"));
    expect(out.get(files.engine[0])).toBe("# served\nNOWCAST:1;FORECAST:1\nFORECAST:1\nOLD:3\nOLD:4\n");
    expect(out.get(files.loader[0])).toBe("NOWCAST;1;1;1\nFORECAST,FCMTA;1;1;1\nEXTRA;0;4;2\nOLD;1;1;1\n");
  });

  it("removes a producer from both lists but not one that extends others", () => {
    const files = setup();
    const out = apply(files, planRemoveProducer(files, "NOWCAST"));
    expect(out.get(files.engine[0])).toBe("# served\nFORECAST:1\nOLD:3\n");
    expect(out.get(files.loader[0])).toBe("FORECAST,FCMTA;1;1;1\nEXTRA;0;4;2");
    expect(() => planRemoveProducer(files, "FORECAST")).toThrow(/extends other producers/);
    const alias = apply(files, planRemoveProducer(files, "FCMTA"));
    expect(alias.get(files.loader[0])).toBe("NOWCAST;1;1;1\nFORECAST;1;1;1\nEXTRA;0;4;2");
  });
});
