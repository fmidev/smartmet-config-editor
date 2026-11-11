#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkClusters, formatJson, formatText, prepare, type ClusterSpec, type Level } from "@smartmet-config-editor/core";

const USAGE = `Usage: smartmet-config-check [options] <cluster-checkout>...

Checks SmartMet Server cluster configurations. Give every cluster checkout that belongs together:
paths from one cluster into another and issues shared by several clusters are reported.

Options:
  --settings <file>   JSON settings: {"clusters": {"<name>": {hosts, env, installRoot, entryPoints, formats}}}
  --format text|json  output format (default text)
  --fail-on <level>   exit with 1 on findings of this level or worse: error (default), warning, notice
  --min-level <level> do not print findings below this level (default notice)
  -h, --help          show this help
`;

const RANK: Record<Level, number> = { error: 0, warning: 1, notice: 2 };

function main(): number {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      settings: { type: "string" },
      format: { type: "string", default: "text" },
      "fail-on": { type: "string", default: "error" },
      "min-level": { type: "string", default: "notice" },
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
  const settings = values.settings
    ? (JSON.parse(readFileSync(values.settings, "utf8")) as { clusters?: Record<string, Partial<ClusterSpec>> })
    : {};
  const specs: ClusterSpec[] = positionals.map((dir) => {
    const name = basename(resolve(dir));
    return { ...(settings.clusters?.[name] ?? {}), name, root: resolve(dir) };
  });
  const roots = Object.fromEntries(specs.map((s) => [s.name, s.root]));
  const findings = prepare(checkClusters(specs), roots);
  const shown = findings.filter((f) => RANK[f.level] <= RANK[minLevel]);
  process.stdout.write(`${values.format === "json" ? formatJson(shown) : formatText(shown)}\n`);
  return findings.some((f) => RANK[f.level] <= RANK[failOn]) ? 1 : 0;
}

process.exitCode = main();
