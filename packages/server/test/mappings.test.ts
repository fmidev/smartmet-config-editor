import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import type { EditResult, GridMappingsDto, MappingPlanDto } from "../src/dto.js";
import { Workspace } from "../src/workspace.js";

const L = (p: string, n: string, k: string, lid: number, lev: string, flag: string, m = "1;1;1") => `${p};${n};2;${k};1001;1;${lid};${lev};${m};0;${flag};;;`;
const MAPPINGS = `# mappings\n${L("MEPS", "T-K", "T-K", 20, "0", "E")}\n${L("MEPS", "DD-D", "DD-D", 6, "10", "E", "2;2;2")}\n`;

function cluster(): string {
  const root = mkdtempSync(join(tmpdir(), "smce-map-"));
  const files: Record<string, string> = {
    "backend.conf": 'engines: { sputnik: { configfile = "sputnik/$(HOSTNAME).conf"; }; grid: { configfile = "grid-engine.conf"; }; };\n',
    "sputnik/h1.conf": "x = 1;\n",
    "grid-engine.conf": 'smartmet : { engine : { grid : { query-server : { mappingFiles = [ "%(DIR)/grid-engine/mapping_fmi.csv" ] } } } }\n',
    "grid-engine/mapping_fmi.csv": MAPPINGS,
  };
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), t);
  }
  execFileSync("git", ["-C", root, "init", "-q"]);
  return root;
}

describe("grid mapping merge", () => {
  it("plans pasted automatic lines and inserts the chosen ones without moving defaults", async () => {
    const root = cluster();
    const workspace = new Workspace({ clusters: [{ name: "c", root }], schemaPaths: [] });
    const app = await buildApp({ workspace, auth: { token: "t" } });
    const call = async <T>(method: "GET" | "POST", url: string, body?: unknown) =>
      (await app.inject({ method, url, payload: body as object, headers: { "x-editor-token": "t" } })).json() as T;

    const info = await call<GridMappingsDto>("GET", "/api/grid-mappings?cluster=c");
    expect(info).toMatchObject({ files: ["grid-engine/mapping_fmi.csv"], hosts: ["h1"] });

    const better = L("MEPS", "T-K", "T-K", 6, "2", "E");
    const dir = L("ECG", "DD-D", "DD-D", 6, "10", "E");
    const plan = await call<MappingPlanDto>("POST", "/api/grid-mappings/plan", { cluster: "c", type: "fmi", text: `${better}\n${dir}\n${L("MEPS", "T-K", "T-K", 20, "0", "E")}` });
    const items = plan.files[0].items;
    expect(items.map((i) => i.status)).toEqual(["new", "new", "present"]);
    expect(items[0].changesDefault).toBe(true);
    expect(items[1].line).toBe(L("ECG", "DD-D", "DD-D", 6, "10", "E", "2;2;2"));

    const r = await call<EditResult>("POST", "/api/grid-mappings/merge", {
      cluster: "c", path: plan.files[0].path, hash: plan.files[0].hash, choices: [{ line: items[0].line }, { line: items[1].line }],
    });
    expect(r.ok).toBe(true);
    const text = readFileSync(join(root, "grid-engine/mapping_fmi.csv"), "utf8").split("\n");
    expect(text).toEqual(["# mappings", L("ECG", "DD-D", "DD-D", 6, "10", "E", "2;2;2"), L("MEPS", "T-K", "T-K", 20, "0", "E"), better, L("MEPS", "DD-D", "DD-D", 6, "10", "E", "2;2;2"), ""].filter((x, i, a) => x !== "" || i === a.length - 1));
    expect((await call<EditResult>("POST", "/api/undo")).ok).toBe(true);
    expect(readFileSync(join(root, "grid-engine/mapping_fmi.csv"), "utf8")).toBe(MAPPINGS);
  });
});
