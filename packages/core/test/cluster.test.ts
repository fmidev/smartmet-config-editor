import { describe, expect, it } from "vitest";
import { checkClusters, formatJson, formatText, prepare, type ClusterSpec } from "../src/index.js";
import { tree } from "./helpers.js";

// Two small synthetic clusters with one instance of each kind of problem.

const GRID_ENGINE = `
@include "%(DIR)/grid-engine/base.conf"
smartmet : { engine : { grid : {
  producerFile = "$(GRID_ENGINE_PRODUCER_FILE)"
  luaFiles = [ "%(DIR)/grid-engine/missing.lua" ]
} } }
`;

function alpha(): string {
  return tree({
    "backend.conf": `
admin: { user = "admin"; password = "alpha-secret-1"; };
activerequests: {
  limit = 200; # Never allow more than 100 simultaneous active requests
  start_limit = 10; # Allow 10 simultaneous requests after the start
};
overrides: (
  { name = ["h2"]; plugins: { wms: { disabled = true; }; }; },
  { name = ["old-host"]; verbose = true; }
);
engines: {
  sputnik: { configfile = "engines/sputnik/$(HOSTNAME)-backend.conf"; };
  grid: { configfile = "engines/grid-engine.conf"; };
  missing: { configfile = "engines/missing.conf"; };
};
plugins: {
  wms: { configfile = "plugins/wms.conf"; };
  timeseries: { disabled = true; configfile = "plugins/timeseries.conf"; };
  broken: { configfile = "plugins/broken.conf"; };
};
`,
    "engines/sputnik/h1-backend.conf": 'hostname = "h1";\n',
    "engines/sputnik/h2-backend.conf": 'hostname = "h2";\n',
    "engines/grid-engine.conf": GRID_ENGINE,
    "engines/grid-engine/base.conf": 'GRID_ENGINE_PRODUCER_FILE = "%(DIR)/producers.csv"\n',
    "engines/grid-engine/producers.csv": "# served\nNOWCAST:1;FORECAST:1\nFORECAST:1\nORPHAN:2\n",
    "tools/radon-to-smartmet.cfg":
      'smartmet : { tools : { grid : { radon2smartmet : { content-source : {\n  producerFile = "/srv/conf/alpha/tools/producers.cfg"\n  connection-string = "user=x password=alpha-secret-2"\n} } } } }\n',
    "tools/producers.cfg": "NOWCAST;1;1;1\nEXTRA;1;1;1\n",
    "plugins/wms.conf": 'aliases = "/srv/conf/beta/plugins/aliases.cfg";\nold = "/home/someone/work/x.conf";\n',
    "plugins/timeseries.conf": "x = 1;\n",
    "plugins/broken.conf": "x = 1\ny = ;\n",
    "leftover.txt": "nothing refers to this\n",
  });
}

function beta(): string {
  return tree({
    "backend.conf": `
activerequests: { limit = 200; # Never allow more than 100 simultaneous active requests
};
plugins: { timeseries: { disabled = true; configfile = "plugins/timeseries.conf"; }; };
`,
    "plugins/timeseries.conf": "x = 1;\n",
    "plugins/aliases.cfg": "A:B\n",
  });
}

function run() {
  const specs: ClusterSpec[] = [
    { name: "alpha", root: alpha() },
    { name: "beta", root: beta() },
  ];
  const roots = Object.fromEntries(specs.map((s) => [s.name, s.root]));
  return prepare(checkClusters(specs), roots);
}

describe("checkClusters", () => {
  const findings = run();
  const of = (cluster: string, rule: string) => findings.filter((f) => f.cluster === cluster && f.rule === rule);

  it("derives hosts from $(HOSTNAME) files and applies overrides per host", () => {
    expect(of("alpha", "module-disabled").map((f) => f.message)).toEqual([
      "backend: plugins.timeseries is disabled on every host but still configured",
    ]);
  });

  it("reports parse errors and missing module configuration files", () => {
    expect(of("alpha", "parse-error")).toMatchObject([{ level: "error", path: "plugins/broken.conf", loc: { line: 2 } }]);
    expect(of("alpha", "missing-configfile")).toMatchObject([{ level: "error", message: expect.stringContaining("engines.missing") }]);
  });

  it("compares grid producer lists, including concatenation producers", () => {
    expect(of("alpha", "grid-producer-not-loaded").map((f) => f.message)).toEqual([
      expect.stringContaining("FORECAST is used to extend another producer's time series"),
      expect.stringContaining("ORPHAN is served"),
    ]);
    expect(of("alpha", "grid-producer-not-served").map((f) => [f.path, f.loc?.line])).toEqual([["tools/producers.cfg", 2]]);
  });

  it("reports paths into other clusters, personal paths and missing files", () => {
    expect(of("alpha", "cross-cluster-path")).toMatchObject([{ path: "plugins/wms.conf", message: expect.stringContaining("beta") }]);
    expect(of("alpha", "personal-path")).toMatchObject([{ path: "plugins/wms.conf", loc: { line: 2 } }]);
    expect(of("alpha", "missing-file").map((f) => f.message)).toEqual([expect.stringContaining("engines/grid-engine/missing.lua")]);
  });

  it("reports comments that contradict values and matches findings across clusters", () => {
    const [a] = of("alpha", "comment-contradicts-value");
    expect(a).toMatchObject({ path: "backend.conf", alsoIn: ["beta"] });
    expect(of("alpha", "override-no-host").map((f) => f.message)).toEqual([expect.stringContaining('"old-host"')]);
    expect(of("alpha", "unreferenced-file").map((f) => f.path)).toContain("leftover.txt");
  });

  it("never prints a secret value", () => {
    const out = formatText(findings) + formatJson(findings);
    expect(of("alpha", "committed-secret").length).toBeGreaterThan(0);
    expect(out).not.toMatch(/alpha-secret-1|alpha-secret-2/);
  });
});
