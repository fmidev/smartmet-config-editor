#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  checkClusters,
  checkNodeVersion,
  DEFAULT_SCHEMA_DIR,
  expandVariables,
  gridToDocument,
  parseGridConfig,
  ParseError,
  parseLibconfig,
  validate,
  type Finding,
  formatJson,
  formatText,
  liveCheckClusters,
  markAccepted,
  loadSchemas,
  prepare,
  type ClusterSpec,
  type Level,
} from "@smartmet-config-editor/core";

const USAGE = `Usage: smack [check] [options] <cluster-checkout>...
       smack [check] --module <id> [--schemas <path>] <file>...
       smack edit [options] <cluster-checkout>...   (smack edit --help)

Checks SmartMet Server cluster configurations. Give every cluster checkout that belongs together:
paths from one cluster into another and issues shared by several clusters are reported.

Options:
  --settings <file>   JSON settings: {"clusters": {"<name>": {hosts, env, installRoot, entryPoints, formats}}}
  --schemas <path>    module schemas: a file, a directory of schemas, or a directory of module
                      checkouts (<repo>/cnf/config-schema.json). Repeatable. Default:
                      ${DEFAULT_SCHEMA_DIR}
  --no-schemas        do not check settings against module schemas
  (findings listed in a cluster's .smartmet-config-check.json are shown as accepted and do
   not fail the check)
  --live              also ask each backend host's running server what it has loaded
                      (public admin requests only, one host at a time)
  --live-url <tmpl>   URL of a host's server for --live (default http://{host}:{port})
  --module <id>       check single configuration files of one module ("server",
                      "engines.querydata", ...) against its schema, for the module's own tests
  --format text|json  output format (default text)
  --fail-on <level>   exit with 1 on findings of this level or worse: error (default), warning, notice
  --min-level <level> do not print findings below this level (default warning; the
                      number of notices is still reported)
  -h, --help          show this help
`;

const RANK: Record<Level, number> = { error: 0, warning: 1, notice: 2 };

async function main(): Promise<number> {
  const tooOld = checkNodeVersion(process.versions.node);
  if (tooOld) {
    process.stderr.write(`${tooOld}\n`);
    return 2;
  }
  const argv = process.argv.slice(2);
  if (argv[0] === "edit") {
    // Loaded only for the editor, so a check does not load the web server.
    const { runEditor } = await import("@smartmet-config-editor/server/cli");
    await runEditor(argv.slice(1));
    return 0;
  }
  const { values, positionals } = parseArgs({
    args: argv[0] === "check" ? argv.slice(1) : argv,
    allowPositionals: true,
    options: {
      settings: { type: "string" },
      schemas: { type: "string", multiple: true },
      "no-schemas": { type: "boolean" },
      module: { type: "string" },
      live: { type: "boolean" },
      "live-url": { type: "string" },
      format: { type: "string", default: "text" },
      "fail-on": { type: "string", default: "error" },
      "min-level": { type: "string", default: "warning" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help || positionals.length === 0) {
    process.stdout.write(USAGE);
    return values.help ? 0 : 2;
  }
  const failOn = values["fail-on"] as Level;
  const minLevel = values["min-level"] as Level;
  if (!(failOn in RANK) || !(minLevel in RANK) || !["text", "json"].includes(values.format!)) {
    process.stderr.write(USAGE);
    return 2;
  }
  if (values.module) return checkFiles(values.module, positionals, values.schemas ?? [DEFAULT_SCHEMA_DIR], values.format!, failOn, minLevel);
  const settings = values.settings
    ? (JSON.parse(readFileSync(values.settings, "utf8")) as { clusters?: Record<string, Partial<ClusterSpec>> })
    : {};
  const specs: ClusterSpec[] = positionals.map((dir) => {
    const name = basename(resolve(dir));
    return { ...(settings.clusters?.[name] ?? {}), name, root: resolve(dir) };
  });
  const roots = Object.fromEntries(specs.map((s) => [s.name, s.root]));
  const schemas = values["no-schemas"] ? undefined : loadSchemas(values.schemas ?? [DEFAULT_SCHEMA_DIR]);
  const all = checkClusters(specs, { schemas });
  if (values.live) all.push(...(await liveCheckClusters(specs, { urlTemplate: values["live-url"] })));
  const findings = prepare(markAccepted(all, roots), roots);
  const shown = findings.filter((f) => RANK[f.level] <= RANK[minLevel]);
  process.stdout.write(`${values.format === "json" ? formatJson(shown) : formatText(shown)}\n`);
  const hidden = findings.length - shown.length;
  if (hidden > 0 && values.format !== "json")
    process.stdout.write(`${hidden} finding(s) below ${minLevel} not shown (--min-level notice shows them)\n`);
  return findings.some((f) => !f.accepted && RANK[f.level] <= RANK[failOn]) ? 1 : 0;
}

/** Validates single files of one module against its schema. */
function checkFiles(module: string, files: string[], schemaPaths: string[], format: string, failOn: Level, minLevel: Level): number {
  const registry = loadSchemas(schemaPaths);
  const entry = registry.get(module);
  if (!entry) {
    process.stderr.write(`No schema for ${module} in ${schemaPaths.join(", ")}\n`);
    return 2;
  }
  const findings: Finding[] = [];
  for (const file of files.map((f) => resolve(f))) {
    let doc;
    try {
      doc = entry.schema.format === "gridconf" ? gridToDocument(parseGridConfig(file, { env: process.env as Record<string, string> })) : parseLibconfig(file);
    } catch (e) {
      if (!(e instanceof ParseError)) throw e;
      findings.push({ rule: "parse-error", level: "error", message: e.message, loc: e.loc, cluster: "", key: "" });
      continue;
    }
    if (entry.schema.format !== "gridconf") {
      for (const u of expandVariables(doc.root, process.env as Record<string, string>))
        findings.push({ rule: "unknown-variable", level: "warning", message: `$(${u.name}) is not defined`, loc: u.loc, cluster: "", key: "" });
    }
    for (const i of validate(doc, entry.schema, entry.defs, undefined, (p) => existsSync(p)))
      findings.push({ ...i, loc: i.loc.line > 0 ? i.loc : { file: i.loc.file, line: 1 }, cluster: "", key: `${i.rule}|${i.path}` });
  }
  const reported = prepare(findings, { "": process.cwd() }).filter((f) => RANK[f.level] <= RANK[minLevel]);
  process.stdout.write(`${format === "json" ? formatJson(reported) : formatText(reported).replace(/^\//gm, "")}\n`);
  return findings.some((f) => RANK[f.level] <= RANK[failOn]) ? 1 : 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 2;
  },
);
