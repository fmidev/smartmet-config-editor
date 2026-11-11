import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseLibconfig } from "../src/libconfig/parse.js";
import { expandVariables, hostLookup } from "../src/libconfig/spine.js";
import { lookup, type Scalar } from "../src/libconfig/tree.js";
import { tree } from "./helpers.js";

function doc(text: string) {
  return parseLibconfig(join(tree({ "main.conf": text }), "main.conf"));
}

describe("spine conventions", () => {
  it("expands $(VAR) from settings, then the environment, never from the setting itself", () => {
    const d = doc('BASE = "/srv";\na = "$(BASE)/x";\nUSER = "$(USER)";\nb = "$(HOSTNAME)-backend.conf";\nc = "$(NOPE)";\n');
    const unknown = expandVariables(d.root, { USER: "smartmet", HOSTNAME: "h1" });
    expect((lookup(d.root, "a") as Scalar).value).toBe("/srv/x");
    expect((lookup(d.root, "b") as Scalar).value).toBe("h1-backend.conf");
    expect(unknown.map((u) => u.name)).toEqual(["NOPE"]);
  });

  it("applies the first matching override that has the setting, matching host name prefixes", () => {
    const d = doc(`
      verbose = false;
      plugins: { wms: { disabled = false; }; };
      overrides: (
        { name = ["web1.app"]; verbose = true; },
        { name = ["WEB1", "web2"]; plugins: { wms: { disabled = true; }; }; }
      );`);
    expect(hostLookup(d.root, "web1.app.example.org", "verbose")).toMatchObject({ value: true });
    expect(hostLookup(d.root, "web1.app.example.org", "plugins.wms.disabled")).toMatchObject({ value: true });
    expect(hostLookup(d.root, "web3.app.example.org", "plugins.wms.disabled")).toMatchObject({ value: false });
  });
});
