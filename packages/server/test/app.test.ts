import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import type { EditResult, FileDto, ModuleDto, StateDto } from "../src/dto.js";
import { Workspace } from "../src/workspace.js";

const SCHEMA = {
  schema: "smartmet-config-schema/1",
  module: "server",
  format: "libconfig",
  root: {
    type: "group",
    settings: {
      port: { type: "int", default: 8080, doc: "HTTP port" },
      verbose: { type: "bool", default: false, hostOverride: true },
      admin: { type: "group", settings: { user: { type: "string", secret: true }, password: { type: "string", secret: true } } },
      overrides: { type: "overrides" },
      engines: { type: "group", additional: "allow" },
      plugins: { type: "group", additional: "allow" },
    },
  },
};

function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "smce-srv-"));
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), t);
  }
  const g = (...a: string[]) => execFileSync("git", ["-C", root, ...a], { encoding: "utf8" });
  g("init", "-q", "-b", "main");
  g("-c", "user.name=T", "-c", "user.email=t@example.org", "add", "-A");
  g("-c", "user.name=T", "-c", "user.email=t@example.org", "commit", "-q", "-m", "init");
  g("config", "user.name", "T");
  g("config", "user.email", "t@example.org");
  return root;
}

const MAIN = `port = 8080;
admin: { user = "adm"; password = "s3cret-pw"; };
overrides: ( { name = ["h2"]; verbose = true; } );
engines: { sputnik: { configfile = "sputnik/$(HOSTNAME).conf"; }; };
`;

let alpha: string;
let beta: string;
let schemas: string;

async function setup() {
  alpha = repo({ "backend.conf": MAIN, "sputnik/h1.conf": "x = 1;\n", "sputnik/h2.conf": "x = 1;\n" });
  beta = repo({ "backend.conf": MAIN.replace("8080", "8081"), "sputnik/h3.conf": "x = 1;\n" });
  schemas = mkdtempSync(join(tmpdir(), "smce-schema-"));
  writeFileSync(join(schemas, "server.json"), JSON.stringify(SCHEMA));
  const workspace = new Workspace({ clusters: [{ name: "alpha", root: alpha }, { name: "beta", root: beta }], schemaPaths: [schemas] });
  const app = await buildApp({ workspace, auth: { token: "tok", hosts: ["127.0.0.1:1"] } });
  const call = async <T>(method: "GET" | "POST", url: string, body?: unknown) => {
    const r = await app.inject({ method, url, payload: body as object, headers: { "x-editor-token": "tok", host: "127.0.0.1:1" } });
    return { status: r.statusCode, body: r.json() as T, raw: r.body };
  };
  return { app, call };
}

describe("editor server", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    ctx = await setup();
  });

  it("refuses requests without the token or with a foreign Host", async () => {
    expect((await ctx.app.inject({ url: "/api/state" })).statusCode).toBe(401);
    expect((await ctx.app.inject({ url: "/api/state", headers: { "x-editor-token": "tok", host: "evil.example:1" } })).statusCode).toBe(401);
    expect((await ctx.call("GET", "/api/state")).status).toBe(200);
  });

  it("lists clusters, roles and hosts", async () => {
    const { body } = await ctx.call<StateDto>("GET", "/api/state");
    expect(body.clusters.map((c) => [c.name, c.roles[0].hosts])).toEqual([
      ["alpha", ["h1", "h2"]],
      ["beta", ["h3"]],
    ]);
  });

  it("never sends secret values", async () => {
    const all = [
      (await ctx.call("GET", "/api/file?cluster=alpha&path=backend.conf")).raw,
      (await ctx.call("GET", "/api/module?cluster=alpha&path=backend.conf")).raw,
      (await ctx.call("GET", "/api/drift")).raw,
      (await ctx.call("GET", "/api/findings")).raw,
    ].join("\n");
    expect(all).not.toMatch(/s3cret-pw|"adm"/);
    expect(all).toContain("<secret>");
  });

  it("refuses paths outside the checkout", async () => {
    expect((await ctx.call("GET", "/api/file?cluster=alpha&path=../../etc/passwd")).status).toBe(400);
    expect((await ctx.call("GET", "/api/file?cluster=alpha&path=.git/config")).status).toBe(400);
  });

  it("shows settings with schema information and per-host values", async () => {
    const { body } = await ctx.call<ModuleDto>("GET", "/api/module?cluster=alpha&path=backend.conf");
    const port = body.rows.find((r) => r.path === "port")!;
    expect(port).toMatchObject({ value: "8080", default: "8080", doc: "HTTP port", source: { path: "backend.conf", line: 1 } });
    expect(body.rows.find((r) => r.path === "verbose")!.hostValues).toEqual({ h1: "", h2: "true" });
  });

  it("edits, detects conflicts, applies to other clusters, undoes and redoes", async () => {
    const file = (await ctx.call<FileDto>("GET", "/api/file?cluster=alpha&path=backend.conf")).body;
    const stale = await ctx.call<EditResult>("POST", "/api/edit", {
      cluster: "alpha", path: "backend.conf", hash: "nope", op: "set", setting: "port", literal: { type: "int", value: 1 },
    });
    expect(stale.body).toMatchObject({ ok: false, conflict: true });
    const r = await ctx.call<EditResult>("POST", "/api/edit", {
      cluster: "alpha", path: "backend.conf", hash: file.hash, op: "set", setting: "verbose", literal: { type: "bool", value: true },
      alsoClusters: ["beta"],
    });
    expect(r.body.ok).toBe(true);
    expect(readFileSync(join(alpha, "backend.conf"), "utf8")).toBe(`${MAIN}verbose = true;\n`);
    expect(readFileSync(join(beta, "backend.conf"), "utf8")).toContain("verbose = true;");
    expect((await ctx.call<EditResult>("POST", "/api/undo")).body.ok).toBe(true);
    expect(readFileSync(join(alpha, "backend.conf"), "utf8")).toBe(MAIN);
    expect(readFileSync(join(beta, "backend.conf"), "utf8")).toBe(MAIN.replace("8080", "8081"));
    expect((await ctx.call<EditResult>("POST", "/api/redo")).body.ok).toBe(true);
    expect(readFileSync(join(beta, "backend.conf"), "utf8")).toBe(`${MAIN.replace("8080", "8081")}verbose = true;\n`);
  });

  it("refuses an edit that cannot be verified and leaves the file alone", async () => {
    const file = (await ctx.call<FileDto>("GET", "/api/file?cluster=alpha&path=backend.conf")).body;
    const r = await ctx.call<EditResult>("POST", "/api/edit", {
      cluster: "alpha", path: "backend.conf", hash: file.hash, op: "set", setting: "admin", literal: { type: "int", value: 1 },
    });
    expect(r.body.ok).toBe(false);
    expect(readFileSync(join(alpha, "backend.conf"), "utf8")).toBe(MAIN);
  });

  it("reports drift between clusters", async () => {
    const { body } = await ctx.call<Array<{ setting: string; values: Record<string, string> }>>("GET", "/api/drift");
    expect(body).toContainEqual(expect.objectContaining({ setting: "port", values: { alpha: "8080", beta: "8081" } }));
  });

  it("commits edits on a topic branch only", async () => {
    const file = (await ctx.call<FileDto>("GET", "/api/file?cluster=alpha&path=backend.conf")).body;
    await ctx.call("POST", "/api/edit", {
      cluster: "alpha", path: "backend.conf", hash: file.hash, op: "set", setting: "port", literal: { type: "int", value: 9090 },
    });
    expect((await ctx.call<{ ok: boolean }>("POST", "/api/commit", { cluster: "alpha", branch: "main", message: "x" })).body.ok).toBe(false);
    const c = await ctx.call<{ ok: boolean; message: string }>("POST", "/api/commit", { cluster: "alpha", branch: "fix-port", message: "Port 9090" });
    expect(c.body).toMatchObject({ ok: true });
    const log = execFileSync("git", ["-C", alpha, "log", "--oneline", "-1"], { encoding: "utf8" });
    expect(log).toContain("Port 9090");
    expect(execFileSync("git", ["-C", alpha, "branch", "--show-current"], { encoding: "utf8" }).trim()).toBe("fix-port");
    const push = await ctx.call<{ ok: boolean; message: string }>("POST", "/api/commit", { cluster: "alpha", branch: "fix-port", message: "y", push: true });
    expect(push.body.ok).toBe(false);
  });

  it("accepts findings into the cluster's file and undoes it", async () => {
    const findings = (await ctx.call<Array<{ rule: string; detail?: string; accepted?: unknown; path?: string }>>("GET", "/api/findings?cluster=alpha")).body;
    const f = findings.find((x) => x.rule === "default-used" && x.detail === "verbose")!;
    const r = await ctx.call<{ ok: boolean }>("POST", "/api/accept", { cluster: "alpha", rule: f.rule, path: f.path, contains: f.detail, reason: "fine" });
    expect(r.body.ok).toBe(true);
    const after = (await ctx.call<typeof findings>("GET", "/api/findings?cluster=alpha")).body;
    expect(after.find((x) => x.rule === "default-used" && x.detail === "verbose")?.accepted).toMatchObject({ reason: "fine", by: expect.any(String) });
    expect(after.some((x) => x.rule === "unreferenced-file" && x.path === ".smartmet-config-check.json")).toBe(false);
    expect((await ctx.call<{ ok: boolean }>("POST", "/api/undo")).body.ok).toBe(true);
    expect(existsSync(join(alpha, ".smartmet-config-check.json"))).toBe(false);
  });

  it("sets a value for chosen hosts through overrides", async () => {
    const file = (await ctx.call<FileDto>("GET", "/api/file?cluster=alpha&path=backend.conf")).body;
    const r = await ctx.call<EditResult>("POST", "/api/edit", {
      cluster: "alpha", path: "backend.conf", hash: file.hash, op: "set", setting: "verbose", literal: { type: "bool", value: false }, hosts: ["h2"],
    });
    expect(r.body.ok).toBe(true);
    expect(readFileSync(join(alpha, "backend.conf"), "utf8")).toContain('overrides: ( { name = ["h2"]; verbose = false; } );');
    const m = (await ctx.call<ModuleDto>("GET", "/api/module?cluster=alpha&path=backend.conf")).body;
    expect(m.hosts).toEqual(["h1", "h2"]);
  });
});
