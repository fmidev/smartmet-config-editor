import { describe, expect, it } from "vitest";
import { mergeMappings, planMappingMerge } from "../src/gridconf/mappings.js";

const line = (producer: string, name: string, key: string, levelId: number, level: string, flag: string, methods = "1;1;1") =>
  `${producer};${name};2;${key};1001;1;${levelId};${level};${methods};0;${flag};;;`;

const MAIN = [
  "# producer;name;keytype;key;geometry;...",
  line("MEPS", "T-K", "T-K", 20, "0", "E"),
  line("MEPS", "T-K", "T-K", 6, "2", "D"),
  "# wind",
  line("MEPS", "DD-D", "DD-D", 6, "10", "E", "2;1;1"),
  line("ZZZ", "T-K", "T-K", 6, "2", "E"),
  "",
].join("\n");

describe("merging automatic mapping lines", () => {
  it("recognises present lines and checks interpolation methods", () => {
    const plan = planMappingMerge(MAIN, [
      line("MEPS", "T-K", "T-K", 20, "0", "E"),
      line("ECG", "DD-D", "DD-D", 6, "10", "E", "1;1;1"),
      line("ECG", "XX-K", "XX-K", 6, "2", "D", "1;1;1"),
      line("ECG", "WDIR-D", "WDIR-D", 6, "10", "E", "1;1;1"),
    ]);
    expect(plan.items.map((i) => i.status)).toEqual(["present", "new", "new", "new"]);
    const dd = plan.items[1];
    expect(dd.line).toBe(line("ECG", "DD-D", "DD-D", 6, "10", "E", "2;1;1"));
    expect(dd.issues[0].message).toMatch(/mostly use 2;1;1/);
    expect(plan.items[2].issues[0].message).toMatch(/generic methods/);
    const dir = plan.items[3];
    expect(dir.line).toBe(line("ECG", "WDIR-D", "WDIR-D", 6, "10", "E", "2;1;1"));
    expect(dir.issues.map((i) => i.level)).toContain("error");
  });

  it("keeps the current default unless asked, and inserts new groups where they sort", () => {
    const better = line("MEPS", "T-K", "T-K", 6, "0", "E");
    const plan = planMappingMerge(MAIN, [better]);
    expect(plan.items[0]).toMatchObject({ changesDefault: true, defaultBefore: "T-K tropopause(20):0", defaultInRuleOrder: "T-K height(6):0" });

    const kept = mergeMappings(MAIN, [{ line: better }]).split("\n");
    expect(kept.indexOf(better)).toBe(2); // after the current (tropopause) default
    const changed = mergeMappings(MAIN, [{ line: better, newDefault: true }]).split("\n");
    expect(changed.indexOf(better)).toBe(1); // before it: the new default

    const g = line("NEW", "T-K", "T-K", 6, "2", "E");
    const out = mergeMappings(MAIN, [{ line: g }]).split("\n");
    expect(out.indexOf(g)).toBe(5); // after MEPS;DD-D, before ZZZ
    // Existing lines are untouched
    expect(out.filter((l) => l !== g).join("\n")).toBe(MAIN);
  });

  it("puts a worse level after the existing ones of its group", () => {
    const g = line("ZZZ", "T-K", "T-K", 2, "850", "D");
    const out = mergeMappings(MAIN, [{ line: g }]);
    expect(out.endsWith(`${line("ZZZ", "T-K", "T-K", 6, "2", "E")}\n${g}\n`)).toBe(true);
  });
});

describe("a new group from several automatic lines", () => {
  it("orders the group by level even when the lines come in text order", () => {
    const t20 = line("NEWP", "T-K", "T-K", 20, "0", "E");
    const t2 = line("NEWP", "T-K", "T-K", 6, "2", "E");
    const out = mergeMappings(MAIN, [{ line: t20 }, { line: t2 }]).split("\n");
    expect(out.indexOf(t2)).toBeLessThan(out.indexOf(t20));
  });
});
