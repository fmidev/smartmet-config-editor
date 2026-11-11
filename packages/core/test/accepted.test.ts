import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ACCEPTED_FILE, addAccepted, markAccepted } from "../src/accepted.js";
import type { Finding } from "../src/types.js";
import { tree } from "./helpers.js";

describe("accepted findings", () => {
  it("marks findings by rule, path and a part of the message", () => {
    const root = tree({ "a.conf": "" });
    addAccepted(root, { rule: "grid-producer-not-served", path: "p.cfg", contains: "NEMO", reason: "loaded for the GUI only" });
    const f = (message: string, file = "p.cfg"): Finding => ({
      rule: "grid-producer-not-served", level: "warning", message, cluster: "c", key: "", loc: { file: join(root, file), line: 1 },
    });
    const marked = markAccepted([f("grid producer NEMO is loaded"), f("grid producer LAPS is loaded"), f("NEMO", "q.cfg")], { c: root });
    expect(marked.map((m) => m.accepted?.reason)).toEqual(["loaded for the GUI only", undefined, undefined]);
    expect(JSON.parse(readFileSync(join(root, ACCEPTED_FILE), "utf8")).accepted).toHaveLength(1);
  });
});
