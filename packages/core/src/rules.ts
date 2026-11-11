import { existsSync, readFileSync, statSync } from "node:fs";
import { relative } from "node:path";
import { listFiles, type Cluster, type ParsedFile, type PathMapper } from "./cluster.js";
import { parseEngineProducers, parseLoaderProducers, type ProducerRef } from "./gridconf/producers.js";
import { lookup, walkScalars } from "./libconfig/tree.js";
import type { RefersTo } from "./schema/types.js";
import type { SchemaRegistry } from "./schema/load.js";
import { validate } from "./schema/validate.js";
import { gridToDocument } from "./gridconf/tree.js";
import { findProducerFiles } from "./gridconf/producer-edit.js";
import { findMappingFiles } from "./gridconf/files.js";
import { lintMappings } from "./gridconf/mappings.js";
import { Secret } from "./secrets.js";
import type { Finding, Level, Loc } from "./types.js";

/** Context shared by the rules for one cluster. */
interface Ctx {
  cluster: Cluster;
  mapper: PathMapper;
  findings: Finding[];
}

function rel(ctx: Ctx, file: string): string {
  const r = relative(ctx.cluster.root, file);
  return r.startsWith("..") ? file : r;
}

function emit(ctx: Ctx, rule: string, level: Level, message: string, loc: Loc | undefined, detail = "", hosts?: string[]) {
  ctx.findings.push({
    rule,
    level,
    message,
    loc,
    cluster: ctx.cluster.spec.name,
    hosts,
    key: `${rule}|${loc ? rel(ctx, loc.file) : ""}|${detail}`,
  });
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Parse errors in any file smartmetd or a tool reads. */
function parseErrors(ctx: Ctx): void {
  for (const pf of ctx.cluster.files.values()) {
    if (!pf.error) continue;
    if (pf.error.code === "unknown-variable") {
      emit(
        ctx,
        "unknown-variable",
        "warning",
        `$(${pf.error.detail}) is not defined in the file or the configured environment; the rest of the file was not checked (read by ${pf.via})`,
        pf.error.loc,
        pf.error.detail,
      );
      continue;
    }
    emit(ctx, "parse-error", "error", `${pf.error.message} (${pf.format}, read by ${pf.via})`, pf.error.loc, pf.error.message);
  }
}

/** $(VAR) references that are neither settings nor in the configured environment. */
function unknownVariables(ctx: Ctx): void {
  const seen = new Set<string>();
  for (const pf of ctx.cluster.files.values()) {
    for (const u of pf.unknownVariables) {
      const k = `${u.loc.file}:${u.loc.line}:${u.name}`;
      if (seen.has(k) || u.name === "HOSTNAME") continue;
      seen.add(k);
      emit(ctx, "unknown-variable", "warning", `$(${u.name}) is not a setting and not in the configured environment`, u.loc, u.name);
    }
  }
}

/** Engines and plugins: missing configuration files, modules disabled everywhere. */
function modules(ctx: Ctx): void {
  for (const role of ctx.cluster.roles) {
    const byModule = new Map<string, { enabled: string[]; disabled: string[]; missing: string[]; loc: Loc; text?: string }>();
    for (const [host, { modules }] of role.perHost) {
      for (const m of modules) {
        const id = `${m.section}.${m.name}`;
        const entry = byModule.get(id) ?? { enabled: [], disabled: [], missing: [], loc: m.loc, text: m.configfileText };
        byModule.set(id, entry);
        (m.disabled ? entry.disabled : entry.enabled).push(host);
        if (!m.disabled && m.configfile && !existsSync(m.configfile)) entry.missing.push(host);
      }
    }
    const allHosts = role.hosts;
    for (const [id, e] of byModule) {
      if (e.missing.length > 0) {
        const hosts = e.missing.length === allHosts.length ? undefined : e.missing.filter(Boolean);
        emit(ctx, "missing-configfile", "error", `${role.name}: ${id} is enabled but its configuration file ${e.text ?? ""} does not exist`, e.loc, id, hosts);
      }
      if (e.enabled.length === 0)
        emit(ctx, "module-disabled", "notice", `${role.name}: ${id} is disabled on every host but still configured`, e.loc, id);
    }
  }
}

/**
 * Grid producers served by the engine (including concatenation producers that extend a time
 * series) must be loaded by a loader, and loaded producers should be served.
 */
function gridProducerLists(ctx: Ctx): void {
  const { engine, loader } = findProducerFiles(ctx.cluster, ctx.mapper);
  if (engine.length === 0 || loader.length === 0) return;
  const all: ProducerRef[] = engine.flatMap((f) => parseEngineProducers(f, readFileSync(f, "utf8")));
  for (const p of all.filter((x) => x.invalid))
    emit(ctx, "grid-producer-line-ignored", "warning", `"${p.name}${p.geometry !== undefined ? `:${p.geometry}` : ""}" is not PRODUCER:GEOMETRY, so the grid engine ignores it`, p.loc, p.name);
  const served = all.filter((p) => !p.invalid);
  const loaded: ProducerRef[] = loader.flatMap((f) => parseLoaderProducers(f, readFileSync(f, "utf8")));
  const loadedNames = new Set(loaded.map((p) => p.name));
  const servedNames = new Set(served.map((p) => p.name));
  const loaderFiles = loader.map((f) => rel(ctx, f)).join(", ");
  const engineFiles = engine.map((f) => rel(ctx, f)).join(", ");
  const reported = new Set<string>();
  for (const p of served) {
    if (loadedNames.has(p.name) || reported.has(p.name)) continue;
    reported.add(p.name);
    const role = p.primary ? "served" : "used to extend another producer's time series";
    emit(ctx, "grid-producer-not-loaded", "warning", `grid producer ${p.name} is ${role} but no loader loads it (${loaderFiles})`, p.loc, p.name);
  }
  reported.clear();
  for (const p of loaded) {
    if (servedNames.has(p.name) || reported.has(p.name)) continue;
    reported.add(p.name);
    emit(ctx, "grid-producer-not-served", "warning", `grid producer ${p.name} is loaded but the grid engine does not serve it (${engineFiles})`, p.loc, p.name);
  }
}

/** Absolute paths into another cluster's configuration. */
function crossClusterPaths(ctx: Ctx): void {
  for (const r of ctx.cluster.refs) {
    if (!r.pointsInto) continue;
    emit(ctx, "cross-cluster-path", "warning", `${r.name || "value"} points into the ${r.pointsInto} cluster's configuration: ${r.value}`, r.loc, r.value);
  }
}

/** Relative file references that resolve nowhere. */
function missingFiles(ctx: Ctx): void {
  const seen = new Set<string>();
  for (const r of ctx.cluster.refs) {
    if (r.value.startsWith("/") && r.candidates.length === 0) continue; // a path on the host
    if (r.name === "configfile") continue; // module configuration files: see missing-configfile
    if (!/\.(conf|cfg|csv|json|lua)$/i.test(r.value)) continue;
    // A bare file name is a file reference only if the setting says so; others (templates, for
    // example) are looked up from a directory the schema will name.
    if (!r.value.includes("/") && !/file|config|include/i.test(r.name)) continue;
    if (r.candidates.some((c) => existsSync(c))) continue;
    const k = `${r.loc.file}:${r.loc.line}:${r.value}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const shown = rel(ctx, r.value.startsWith("/") ? r.value : (r.candidates[0] ?? r.value));
    emit(ctx, "missing-file", "warning", `${r.name || "value"} refers to ${shown}, which is not in the checkout`, r.loc, r.value);
  }
}

const PERSONAL = /\/home\/[A-Za-z][\w.-]*\//;

/** Personal home directory paths in any non-comment line. */
function personalPaths(ctx: Ctx, all: string[]): void {
  for (const f of all) {
    if (!isText(f)) continue;
    readFileSync(f, "utf8")
      .split("\n")
      .forEach((line, i) => {
        const t = line.trim();
        if (t.startsWith("#") || t.startsWith("//")) return;
        const code = t.replace(/\s(#|\/\/).*$/, "");
        const m = PERSONAL.exec(code);
        if (m) emit(ctx, "personal-path", "warning", `personal or development path ${m[0]}...`, { file: f, line: i + 1 }, m[0]);
      });
  }
}

function isText(f: string): boolean {
  return /\.(conf|cfg|csv|json|lua|txt|sh)$/i.test(f);
}

/** Files nothing reads. */
function unreferenced(ctx: Ctx, all: string[]): void {
  const reached = new Set<string>();
  const dirs: string[] = [];
  for (const pf of ctx.cluster.files.values()) {
    reached.add(pf.file);
    for (const f of pf.libconfig?.files ?? pf.grid?.files ?? []) reached.add(ctx.mapper.map(f)?.file ?? f);
  }
  for (const role of ctx.cluster.roles)
    for (const { modules } of role.perHost.values()) for (const m of modules) if (m.configfile) reached.add(m.configfile);
  for (const r of ctx.cluster.refs) {
    for (const c of r.candidates) {
      if (isDir(c)) dirs.push(`${c}/`);
      else if (existsSync(c)) reached.add(c);
    }
  }
  for (const f of all) {
    if (reached.has(f) || dirs.some((d) => f.startsWith(d))) continue;
    const r = rel(ctx, f);
    if (/(^|\/)(README|LICENSE)[^/]*$|^\.git|^\.smartmet-config-check\.json$/.test(r)) continue;
    emit(ctx, "unreferenced-file", "notice", `no configuration refers to ${r}`, { file: f, line: 1 }, "");
  }
}

const BOUND_WORDS = /\b(never|max(imum)?|at most|more than|up to|allow(s|ed)?|limit(s|ed)?)\b/i;

/** Trailing comments that state a different bound than the value. */
function commentValues(ctx: Ctx): void {
  for (const pf of ctx.cluster.files.values()) {
    const doc = pf.libconfig;
    if (!doc) continue;
    const ints = new Map<string, { value: number; path: string }>();
    walkScalars(doc.root, (s, path) => {
      if ((s.type === "int" || s.type === "int64") && typeof s.value === "number")
        ints.set(`${s.loc.file}:${s.loc.line}`, { value: s.value, path });
    });
    for (const c of doc.comments) {
      // "0 = never" style legends describe special values, not the setting
      if (!c.trailing || !BOUND_WORDS.test(c.text) || /default|\d+\s*=/i.test(c.text)) continue;
      const setting = ints.get(`${c.loc.file}:${c.loc.line}`);
      if (!setting) continue;
      const numbers = [...c.text.matchAll(/(?<![\w.])\d+(?![\w.])/g)].map((m) => Number(m[0]));
      if (numbers.length === 0 || numbers.includes(setting.value)) continue;
      emit(
        ctx,
        "comment-contradicts-value",
        "warning",
        `${setting.path} = ${setting.value}, but the comment says "${c.text.replace(/^(#|\/\/)\s*/, "").trim()}"`,
        c.loc,
        setting.path,
      );
    }
  }
}

/** Credentials committed to the repository, counted per file (values are never shown). */
function committedSecrets(ctx: Ctx): void {
  for (const pf of ctx.cluster.files.values()) {
    let count = 0;
    if (pf.libconfig) walkScalars(pf.libconfig.root, (s) => void (s.value instanceof Secret && count++));
    if (pf.grid) count += pf.grid.attributes.filter((a) => a.value instanceof Secret).length;
    if (count > 0)
      emit(ctx, "committed-secret", "notice", `${count} credential value(s) committed; consider $(VAR) from the environment or an @include outside git`, { file: pf.file, line: 1 }, "");
  }
}

/** The grid engine's parameter mapping files: default levels, direction interpolation, duplicates. */
function gridMappingFiles(ctx: Ctx): void {
  for (const f of findMappingFiles(ctx.cluster, ctx.mapper)) {
    for (const l of lintMappings(readFileSync(f, "utf8"))) emit(ctx, l.rule, l.level, l.message, { file: f, line: l.lineno }, l.detail);
  }
}

/** Host overrides (in any libconfig file) whose names match none of the cluster's hosts. */
function overrideHosts(ctx: Ctx): void {
  const hosts = ctx.cluster.roles.flatMap((r) => r.hosts).filter(Boolean);
  if (hosts.length === 0) return;
  for (const pf of ctx.cluster.files.values()) {
    const doc = pf.libconfig;
    if (!doc) continue;
    walkScalars(doc.root, (s, path) => {
      if (!/(^|\.)overrides\.\[\d+\]\.name(\.\[\d+\])?$/.test(path) || typeof s.value !== "string") return;
      const name = s.value.toLowerCase();
      if (hosts.some((h) => h.toLowerCase().startsWith(name))) return;
      emit(ctx, "override-no-host", "notice", `override for "${s.value}" matches none of the cluster's hosts (${hosts.length} known)`, s.loc, s.value);
    });
  }
}

/**
 * Settings checked against the module schemas: types, values, unknown and removed settings,
 * mandatory settings and the defaults that apply. Main files are checked for every host.
 */
function schemas(ctx: Ctx, registry: SchemaRegistry): void {
  const docs: Array<{ pf: ParsedFile; host?: string }> = [];
  for (const role of ctx.cluster.roles) for (const [host, { file }] of role.perHost) docs.push({ pf: file, host });
  for (const pf of ctx.cluster.files.values()) if (pf.module !== "server") docs.push({ pf });
  const seen = new Set<string>();
  const missing = new Set<string>();
  // Names defined by the cluster's modules, for refersTo.
  const resolver = (ref: RefersTo): Set<string> | undefined => {
    const docs2 = [...ctx.cluster.files.values()].filter((pf) => pf.module === ref.module);
    if (docs2.length === 0) return undefined;
    const names = new Set<string>();
    for (const pf of docs2) {
      const d = pf.libconfig ?? (pf.grid ? gridToDocument(pf.grid) : undefined);
      const v = d ? lookup(d.root, ref.names) : undefined;
      if (!v) continue;
      const add = (n: string) => {
        names.add(n);
        if (!ref.aliases || !d) return;
        const g = lookup(d.root, n);
        const a = g?.kind === "group" ? lookup(g, ref.aliases) : undefined;
        if (a?.kind === "scalar" && typeof a.value === "string") names.add(a.value);
        if (a?.kind === "array" || a?.kind === "list") for (const i of a.items) if (i.kind === "scalar" && typeof i.value === "string") names.add(i.value);
      };
      if (v.kind === "array" || v.kind === "list") for (const i of v.items) if (i.kind === "scalar" && typeof i.value === "string") add(i.value);
      if (v.kind === "group") for (const m of v.members) add(m.name);
    }
    return names;
  };
  for (const { pf } of docs) {
    if (!pf.module) continue;
    const doc = pf.libconfig ?? (pf.grid ? gridToDocument(pf.grid) : undefined);
    if (!doc) continue;
    const entry = registry.get(pf.module);
    if (!entry) {
      missing.add(pf.module);
      continue;
    }
    for (const issue of validate(doc, entry.schema, entry.defs, resolver, (p) => existsSync(p))) {
      const loc = issue.loc.line > 0 ? issue.loc : { file: issue.loc.file, line: 1 };
      const k = `${issue.rule}|${loc.file}|${loc.line}|${issue.path}`;
      if (seen.has(k)) continue;
      seen.add(k);
      emit(ctx, issue.rule, issue.level, issue.message, loc, issue.path);
    }
  }
}

/** Runs every rule on a loaded cluster. */
export function check(cluster: Cluster, mapper: PathMapper, registry?: SchemaRegistry): Finding[] {
  const ctx: Ctx = { cluster, mapper, findings: [] };
  const all = listFiles(cluster.root);
  parseErrors(ctx);
  unknownVariables(ctx);
  modules(ctx);
  gridProducerLists(ctx);
  crossClusterPaths(ctx);
  missingFiles(ctx);
  personalPaths(ctx, all);
  unreferenced(ctx, all);
  commentValues(ctx);
  overrideHosts(ctx);
  gridMappingFiles(ctx);
  committedSecrets(ctx);
  if (registry) schemas(ctx, registry);
  return ctx.findings;
}

export type { ParsedFile };
