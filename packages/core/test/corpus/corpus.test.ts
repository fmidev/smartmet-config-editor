import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkClusters, formatJson, formatText, isSecretName, listFiles, loadSchemas, prepare, type ClusterSpec } from "../../src/index.js";
import { ParseError, parseLibconfig } from "../../src/libconfig/parse.js";
import { applyEdit, planRemove, planSet, type Literal } from "../../src/libconfig/edit.js";
import { walkScalars, type Document, type Value } from "../../src/libconfig/tree.js";
import { Secret } from "../../src/secrets.js";

/*
 * Whole-corpus checks on real cluster configurations, which never go into this repository:
 *
 *   CONFIG_CORPUS         directory holding one checkout per cluster
 *   CONFIG_CORPUS_EXPECT  JSON: { "settings"?: {clusters: ...}, "expected": [{cluster, rule, path, line?, contains?}] }
 *   CONFIG_SCHEMAS        optional, colon separated schema paths (see loadSchemas)
 *
 * The reference parser (reference/config-dump, `make -C reference`) must be built.
 * Failure messages never contain configuration values.
 */

const corpus = process.env.CONFIG_CORPUS ?? "";
const expectFile = process.env.CONFIG_CORPUS_EXPECT ?? "";
const here = dirname(fileURLToPath(import.meta.url));
const dumper = resolve(here, "../../../../reference/config-dump");

interface Expected {
  cluster: string;
  rule: string;
  path: string;
  line?: number;
  contains?: string;
}

const clusters = corpus
  ? readdirSync(corpus)
      .filter((d) => statSync(join(corpus, d)).isDirectory())
      .sort()
  : [];

function tsDump(file: string): string[] {
  let doc;
  try {
    doc = parseLibconfig(file);
  } catch (e) {
    if (e instanceof ParseError) return [`#ERROR\t${e.loc.file}:${e.loc.line}\t${e.message}`];
    throw e;
  }
  const out: string[] = [];
  const visit = (v: Value, path: string, line: number) => {
    switch (v.kind) {
      case "group":
        if (path) out.push(`${path}\tgroup\t${v.members.length}\t${line}`);
        for (const m of v.members) visit(m.value, path ? `${path}.${m.name}` : m.name, m.loc.line);
        break;
      case "list":
      case "array":
        out.push(`${path}\t${v.kind}\t${v.items.length}\t${line}`);
        v.items.forEach((item, i) => visit(item, `${path}.[${i}]`, item.loc.line));
        break;
      case "scalar": {
        let value: string;
        if (v.value instanceof Secret) value = "<secret>";
        else if (v.type === "float") value = String(v.value);
        else if (v.type === "string") value = String(v.value).replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n");
        else value = String(v.value);
        out.push(`${path}\t${v.type}\t${value}\t${v.libconfigLine ?? line}`);
        break;
      }
    }
  };
  visit(doc.root, "", 0);
  return out;
}

function normaliseFloat(line: string): string {
  const [path, type, value, l] = line.split("\t");
  return type === "float" ? [path, type, String(Number(value)), l].join("\t") : line;
}

describe.skipIf(!corpus)("corpus", () => {
  it("parses every libconfig candidate exactly as libconfig does", () => {
    expect(existsSync(dumper), "build reference/config-dump first").toBe(true);
    const mismatches: string[] = [];
    let compared = 0;
    for (const cluster of clusters) {
      for (const file of listFiles(join(corpus, cluster))) {
        if (!/\.(conf|cfg)$/.test(file)) continue;
        let ref: string;
        try {
          ref = execFileSync(dumper, [file], { encoding: "utf8", maxBuffer: 1 << 28 });
        } catch (e) {
          ref = (e as { stdout: string }).stdout;
        }
        const a = ref.trimEnd().split("\n").filter(Boolean).map(normaliseFloat);
        const b = tsDump(file).map(normaliseFloat);
        compared++;
        if (a.join("\n") === b.join("\n")) continue;
        // Report only the position and the paths, never values.
        const i = a.findIndex((x, k) => x !== b[k]);
        const where = (s: string | undefined) => (s ? s.split("\t").filter((_, k) => k !== 2).join(" ") : "(none)");
        mismatches.push(`${relative(corpus, file)}: first difference at entry ${i}: libconfig ${where(a[i])} / ours ${where(b[i])}`);
      }
    }
    expect(compared).toBeGreaterThan(0);
    expect(mismatches).toEqual([]);
  });

  it("edits change exactly the setting edited (in memory, nothing is written)", () => {
    const failures: string[] = [];
    let edits = 0;
    const snapshot = (doc: Document) => {
      const m = new Map<string, string>();
      walkScalars(doc.root, (s, path) => m.set(path, `${s.type}:${s.value instanceof Secret ? `<${s.value.fingerprint}>` : String(s.value)}`));
      return m;
    };
    for (const cluster of clusters) {
      for (const file of listFiles(join(corpus, cluster))) {
        if (!/\.conf$/.test(file)) continue;
        let doc: Document;
        try {
          doc = parseLibconfig(file);
        } catch {
          continue;
        }
        const before = snapshot(doc);
        // A spread of settings: every 7th scalar that is a setting value, at most 15 per file.
        const targets: Array<[string, string]> = [];
        let i = 0;
        walkScalars(doc.root, (s, path) => {
          if (/\.\[\d+\]$/.test(path) || s.value instanceof Secret || i++ % 7 !== 0 || targets.length >= 15) return;
          targets.push([path, s.type]);
        });
        for (const [path, type] of targets) {
          const literal: Literal =
            type === "string" ? { type: "string", value: "edited value" } :
            type === "bool" ? { type: "bool", value: !(before.get(path) === "bool:true") } :
            type === "float" ? { type: "float", value: 12.5 } :
            { type: type as "int" | "int64", value: 4242 };
          for (const op of ["set", "remove"] as const) {
            edits++;
            const texts = new Map<string, string>();
            const read = (f: string) => texts.get(f) ?? readFileSync(f, "utf8");
            const edit = op === "set" ? planSet(doc, path, literal, read) : planRemove(doc, path, read);
            texts.set(edit.file, applyEdit(read(edit.file), edit));
            let after: Map<string, string>;
            try {
              after = snapshot(parseLibconfig(file, { read }));
            } catch {
              failures.push(`${relative(corpus, file)}: ${op} ${path} broke the file`);
              continue;
            }
            const expected = new Map(before);
            if (op === "set") expected.set(path, `${type}:${type === "string" ? "edited value" : String(literal.type === "array" ? "" : literal.value)}`);
            else for (const k of before.keys()) if (k === path || k.startsWith(`${path}.`)) expected.delete(k);
            const diff = [...new Set([...expected.keys(), ...after.keys()])].filter((k) => expected.get(k) !== after.get(k));
            if (diff.length) failures.push(`${relative(corpus, file)}: ${op} ${path} also changed ${diff.slice(0, 3).join(", ")}`);
          }
        }
      }
    }
    expect(edits).toBeGreaterThan(100);
    expect(failures).toEqual([]);
  });

  const config = expectFile ? (JSON.parse(readFileSync(expectFile, "utf8")) as { settings?: { clusters?: Record<string, Partial<ClusterSpec>> }; expected: Expected[] }) : { expected: [] };
  const specs: ClusterSpec[] = clusters.map((name) => ({ ...(config.settings?.clusters?.[name] ?? {}), name, root: join(corpus, name) }));
  const schemas = process.env.CONFIG_SCHEMAS ? loadSchemas(process.env.CONFIG_SCHEMAS.split(":")) : undefined;
  const findings = corpus ? prepare(checkClusters(specs, { schemas }), Object.fromEntries(specs.map((s) => [s.name, s.root]))) : [];

  it.skipIf(!expectFile)("reports every known issue", () => {
    const missing = config.expected.filter(
      (e) =>
        !findings.some(
          (f) =>
            f.cluster === e.cluster &&
            f.rule === e.rule &&
            f.path === e.path &&
            (e.line === undefined || f.loc?.line === e.line) &&
            (e.contains === undefined || f.message.includes(e.contains)),
        ),
    );
    expect(missing).toEqual([]);
  });

  it("never prints a secret value", () => {
    const output = formatText(findings) + formatJson(findings);
    const leaks: string[] = [];
    // A user name can equal a word that is in the output anyway, such as a plugin's file name.
    const paths = clusters.flatMap((c) => listFiles(join(corpus, c)).map((f) => relative(corpus, f))).join("\n");
    for (const cluster of clusters) {
      for (const file of listFiles(join(corpus, cluster))) {
        if (!/\.(conf|cfg|csv|json|lua|sh)$/.test(file)) continue;
        readFileSync(file, "utf8")
          .split("\n")
          .forEach((text, i) => {
            const m = /^\s*([A-Za-z_][\w.-]*)\s*[=:]\s*"([^"]{4,})"/.exec(text);
            if (!m || !isSecretName(m[1].split(".").at(-1)) || paths.includes(m[2])) return;
            if (output.includes(m[2])) leaks.push(`${relative(corpus, file)}:${i + 1} (${m[1]})`);
          });
      }
    }
    expect(leaks).toEqual([]);
  });
});
