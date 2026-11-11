import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import {
  applyEdit,
  check,
  gridToDocument,
  hostLookup,
  findMappingFiles,
  findParameterDefinitions,
  mappingFileForType,
  mergeMappings,
  planMappingMerge,
  applyEdits,
  findProducerFiles,
  planAddProducer,
  planRemoveProducer,
  producerStatus,
  ACCEPTED_FILE,
  addAccepted,
  markAccepted,
  liveCheck,
  loadCluster,
  loadSchemas,
  lookup,
  parseLibconfig,
  PathMapper,
  planOverride,
  planRemove,
  formatLiteral,
  planSet,
  prepare,
  Secret,
  walkScalars,
  type Cluster,
  type ClusterSpec,
  type Document,
  type GroupNode,
  type Literal,
  type Node,
  type ParsedFile,
  type ReportedFinding,
  type SchemaRegistry,
  type Value,
} from "@smartmet-config-editor/core";
import type {
  AcceptRequest,
  ClusterDto,
  DriftDto,
  EditRequest,
  EditResult,
  FileDto,
  FindingDto,
  GitDto,
  GridProducerRequest,
  GridMappingsDto,
  MappingMergeRequest,
  MappingPlanDto,
  MappingPlanRequest,
  GridProducersDto,
  Level,
  ModuleDto,
  SettingRowDto,
  StateDto,
} from "./dto.js";
import { maskFile, maskLines } from "./mask.js";

export interface WorkspaceOptions {
  clusters: ClusterSpec[];
  schemaPaths: string[];
  allowPush?: boolean;
}

interface Change {
  file: string;
  before: string;
  after: string;
  /** The edit created the file: undo removes it. */
  created?: boolean;
}

export class UserError extends Error {}

/** Writes a file atomically (temporary file + rename), keeping the mode of an existing file. */
function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.smce-tmp-${process.pid}`;
  writeFileSync(tmp, text);
  try {
    if (existsSync(file)) chmodSync(tmp, statSync(file).mode & 0o7777);
    renameSync(tmp, file);
  } catch (e) {
    if (existsSync(tmp)) unlinkSync(tmp);
    throw e;
  }
}

export function hash(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 32);
}

function git(root: string, args: string[]): string {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 1 << 26 });
}

function valueText(v: Value): string {
  switch (v.kind) {
    case "scalar":
      if (v.value instanceof Secret) return "<secret>";
      if (v.type === "string") return JSON.stringify(v.value);
      if (v.type === "int64") return `${String(v.value)}L`;
      if (v.type === "float") return /[.eE]/.test(String(v.value)) ? String(v.value) : `${String(v.value)}.0`;
      return String(v.value);
    case "array":
      return `[${v.items.map(valueText).join(", ")}]`;
    case "list":
      return `( ${v.items.length} item${v.items.length === 1 ? "" : "s"} )`;
    case "group":
      return `{ ${v.members.length} setting${v.members.length === 1 ? "" : "s"} }`;
  }
}

/** True if a parsed value is the literal that was written (secrets cannot be compared and pass). */
function sameValue(v: Value, l: Literal): boolean {
  if (l.type === "array") return v.kind === "array" && v.items.length === l.items.length && v.items.every((item, i) => sameValue(item, l.items[i]));
  if (v.kind !== "scalar") return false;
  if (v.value instanceof Secret) return l.type === "string";
  const type = v.type === "int64" && l.type === "int" ? "int" : v.type;
  return type === l.type && v.value === l.value;
}

export class Workspace {
  private readonly specs: ClusterSpec[];
  private readonly schemaPaths: string[];
  readonly allowPush: boolean;
  private schemas!: SchemaRegistry;
  private mapper!: PathMapper;
  private clusters = new Map<string, Cluster>();
  private reported: ReportedFinding[] = [];
  private undoStack: Change[][] = [];
  private redoStack: Change[][] = [];
  /** Files changed through the editor since the last commit, per cluster. */
  private edited = new Map<string, Set<string>>();
  /** Results of the last live check per cluster, cleared when the files are read again. */
  private live = new Map<string, FindingDto[]>();
  liveUrl?: string;

  constructor(options: WorkspaceOptions) {
    this.specs = options.clusters.map((c) => ({ ...c, root: resolve(c.root) }));
    this.schemaPaths = options.schemaPaths;
    this.allowPush = options.allowPush ?? false;
    this.reload();
  }

  /** Reads everything again and re-runs every check. */
  reload(): void {
    this.schemas = loadSchemas(this.schemaPaths);
    this.mapper = new PathMapper(this.specs);
    this.clusters.clear();
    const findings = [];
    for (const spec of this.specs) {
      const cluster = loadCluster(spec, this.mapper);
      this.clusters.set(spec.name, cluster);
      findings.push(...check(cluster, this.mapper, this.schemas));
    }
    const roots = Object.fromEntries(this.specs.map((s) => [s.name, s.root]));
    this.reported = prepare(markAccepted(findings, roots), roots);
    this.live.clear();
  }

  /** Asks the cluster's running backends what they have loaded. */
  async liveCheck(clusterName: string): Promise<FindingDto[]> {
    const c = this.cluster(clusterName);
    const found = await liveCheck(c, { urlTemplate: this.liveUrl });
    const dtos = prepare(found, { [clusterName]: c.root }).map((f) => this.toDto(f));
    this.live.set(clusterName, dtos);
    return dtos;
  }

  lastLive(clusterName: string): FindingDto[] | undefined {
    return this.live.get(clusterName);
  }

  private cluster(name: string): Cluster {
    const c = this.clusters.get(name);
    if (!c) throw new UserError(`No cluster ${name}`);
    return c;
  }

  /** An absolute path inside the cluster's checkout; refuses anything outside it. */
  private inside(cluster: Cluster, rel: string): string {
    if (isAbsolute(rel)) throw new UserError("Paths are relative to the cluster");
    const abs = resolve(cluster.root, rel);
    const r = relative(cluster.root, abs);
    if (r.startsWith("..") || isAbsolute(r) || r.split("/").includes(".git")) throw new UserError(`${rel} is outside the checkout`);
    return abs;
  }

  private toDto(f: ReportedFinding): FindingDto {
    return {
      rule: f.rule,
      level: f.level,
      message: f.message,
      cluster: f.cluster,
      path: f.path,
      line: f.loc?.line,
      hosts: f.hosts,
      alsoIn: f.alsoIn,
      detail: f.key.split("|").slice(2).join("|") || undefined,
      accepted: f.accepted ? { reason: f.accepted.reason, by: f.accepted.by, date: f.accepted.date } : undefined,
    };
  }

  /** Records findings as intended in the clusters' .smartmet-config-check.json. */
  accept(req: AcceptRequest, user: string): EditResult {
    if (!req.reason?.trim()) return { ok: false, message: "A reason is needed", changed: [] };
    const changes: Change[] = [];
    for (const name of [req.cluster, ...(req.alsoClusters ?? [])]) {
      const c = this.cluster(name);
      const file = this.inside(c, ACCEPTED_FILE);
      const created = !existsSync(file);
      const before = created ? "" : readFileSync(file, "utf8");
      const after = addAccepted(c.root, {
        rule: req.rule,
        path: req.path || undefined,
        contains: req.contains || undefined,
        reason: req.reason.trim(),
        by: user,
        date: new Date().toISOString().slice(0, 10),
      });
      changes.push({ file, before, after, created });
    }
    this.undoStack.push(changes);
    this.redoStack = [];
    this.track(changes);
    this.reload();
    return { ok: true, changed: changes.map((ch) => this.describe(ch)) };
  }

  state(user: string): StateDto {
    const clusters: ClusterDto[] = [...this.clusters.values()].map((c) => {
      const counts: Record<Level, number> = { error: 0, warning: 0, notice: 0 };
      for (const f of this.reported) if (f.cluster === c.spec.name) counts[f.level]++;
      let branch = "";
      let changed: string[] = [];
      try {
        branch = git(c.root, ["branch", "--show-current"]).trim();
        changed = git(c.root, ["status", "--porcelain"]).split("\n").filter(Boolean);
      } catch {
        // not a git checkout
      }
      return {
        name: c.spec.name,
        roles: c.roles.map((r) => ({ name: r.name, main: relative(c.root, r.main), hosts: r.hosts.filter(Boolean) })),
        modules: [...c.files.values()]
          .filter((pf) => pf.module)
          .map((pf) => ({ id: pf.module!, file: relative(c.root, pf.file), format: pf.format, via: pf.via }))
          .sort((a, b) => a.file.localeCompare(b.file)),
        branch,
        changed,
        counts,
      };
    });
    return {
      clusters,
      schemas: this.schemas.modules(),
      user,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      allowPush: this.allowPush,
    };
  }

  findings(cluster?: string): FindingDto[] {
    return this.reported.filter((f) => !cluster || f.cluster === cluster).map((f) => this.toDto(f));
  }

  file(clusterName: string, rel: string): FileDto {
    const c = this.cluster(clusterName);
    const abs = this.inside(c, rel);
    if (!existsSync(abs)) throw new UserError(`${rel} does not exist`);
    const text = readFileSync(abs, "utf8");
    const pf = c.files.get(abs);
    const format = pf?.format ?? (/\.(conf|cfg)$/.test(abs) ? "libconfig" : "text");
    return {
      cluster: clusterName,
      path: rel,
      text: maskFile(abs, text, format),
      hash: hash(text),
      format,
      module: pf?.module,
      findings: this.reported.filter((f) => f.cluster === clusterName && f.path === rel).map((f) => this.toDto(f)),
    };
  }

  /** The settings of one module configuration file, by its schema. */
  module(clusterName: string, rel: string): ModuleDto {
    const c = this.cluster(clusterName);
    const abs = this.inside(c, rel);
    const pf: ParsedFile | undefined = c.files.get(abs);
    if (!pf?.module) throw new UserError(`${rel} is not a module configuration file`);
    const entry = this.schemas.get(pf.module);
    const doc: Document | undefined = pf.libconfig ?? (pf.grid ? gridToDocument(pf.grid) : undefined);
    const findings = this.reported.filter((f) => f.cluster === clusterName);
    const rows: SettingRowDto[] = [];
    const resolveNode = (n: Node): Node => {
      let cur = n;
      for (let i = 0; i < 20 && "$ref" in cur; i++) {
        const { $ref, ...rest } = cur;
        cur = { ...(entry?.defs[$ref] ?? {}), ...rest } as Node;
      }
      return cur;
    };
    // Findings carry "rule|file|setting path" as their key.
    const findingsOf = (path: string) =>
      findings
        .filter((f) => {
          const [, file, detail] = f.key.split("|");
          return detail === path && (file === rel || f.path === rel);
        })
        .map((f) => this.toDto(f));
    const role = c.roles.find((r) => r.main === abs);
    const hostValuesOf = (path: string): Record<string, string> | undefined => {
      if (!role) return undefined;
      const values: Record<string, string> = {};
      for (const [host, { file }] of role.perHost) {
        const v = file.libconfig ? hostLookup(file.libconfig.root, host, path) : undefined;
        if (host) values[host] = v ? valueText(v) : "";
      }
      return new Set(Object.values(values)).size > 1 ? values : undefined;
    };
    const visit = (node: GroupNode | undefined, group: Value | undefined, prefix: string, depth: number) => {
      const members = group?.kind === "group" ? group.members : [];
      const settings = node?.settings ?? {};
      const seen = new Set<string>();
      const row = (path: string, name: string, raw: Node | undefined, value: Value | undefined, d: number) => {
        const n = raw ? resolveNode(raw) : undefined;
        const kind = n && "type" in n ? (["group", "list", "array", "oneOf", "overrides"].includes(n.type) ? n.type : "scalar") : value?.kind ?? "scalar";
        const r: SettingRowDto = {
          path,
          depth: d,
          kind: kind as SettingRowDto["kind"],
          type: n && "type" in n ? n.type : value?.kind === "scalar" ? value.type : value?.kind,
          doc: n?.doc,
          default: n?.defaultDoc ?? (n?.default !== undefined ? JSON.stringify(n.default) : undefined),
          mandatory: n?.mandatory,
          hostOverride: n?.hostOverride,
          removed: n?.removed,
          deprecated: n?.deprecated,
          secret: n?.secret || (value?.kind === "scalar" && value.value instanceof Secret),
          enum: n && "enum" in n ? n.enum : undefined,
          unit: n && "unit" in n ? n.unit : undefined,
          min: n && "min" in n ? n.min : undefined,
          max: n && "max" in n ? n.max : undefined,
          value: value ? valueText(value) : undefined,
          source: value ? { path: relative(c.root, value.loc.file), line: value.loc.line } : undefined,
          unknown: !raw,
          findings: findingsOf(path),
        };
        if (n?.hostOverride) r.hostValues = hostValuesOf(path);
        rows.push(r);
        if (n && "type" in n && n.type === "group") visit(n, value, path, d + 1);
        else if (!n && value?.kind === "group") visit(undefined, value, path, d + 1);
        else if (n && "type" in n && (n.type === "list" || n.type === "overrides") && value?.kind === "list") {
          value.items.forEach((item, i) => {
            const itemNode = n.type === "list" ? resolveNode((n as { items: Node }).items) : undefined;
            if (item.kind === "group") {
              rows.push({ path: `${path}.[${i}]`, depth: d + 1, kind: "group", value: valueText(item), findings: findingsOf(`${path}.[${i}]`), source: { path: relative(c.root, item.loc.file), line: item.loc.line } });
              visit(itemNode && "type" in itemNode && itemNode.type === "group" ? itemNode : undefined, item, `${path}.[${i}]`, d + 2);
            }
          });
        }
      };
      for (const [name, child] of Object.entries(settings)) {
        const m = members.find((x) => x.name === name || (pf.format === "gridconf" && x.name.toLowerCase() === name.toLowerCase()));
        if (m) seen.add(m.name);
        row(prefix ? `${prefix}.${name}` : name, name, child, m?.value, depth);
      }
      for (const m of members) {
        if (seen.has(m.name)) continue;
        const generic = node?.named?.node ?? node?.map?.node;
        row(prefix ? `${prefix}.${m.name}` : m.name, m.name, generic, m.value, depth);
        if (!generic) rows.at(-1)!.unknown = true;
      }
    };
    if (doc) visit(entry?.schema.root, doc.root, "", 0);
    return {
      cluster: clusterName,
      module: pf.module,
      file: rel,
      format: pf.format,
      schema: entry ? { source: entry.schema.source ?? "", doc: entry.schema.doc } : undefined,
      hosts: role?.hosts.filter(Boolean),
      rows,
    };
  }

  /** Applies a verified edit to one or more clusters; all or nothing. */
  edit(req: EditRequest): EditResult {
    const targets = [req.cluster, ...(req.alsoClusters ?? [])];
    const changes: Change[] = [];
    for (const name of targets) {
      const c = this.cluster(name);
      const abs = this.inside(c, req.path);
      if (!existsSync(abs)) return { ok: false, message: `${name}: ${req.path} does not exist`, changed: [] };
      const text = readFileSync(abs, "utf8");
      if (name === req.cluster && hash(text) !== req.hash)
        return { ok: false, conflict: true, message: `${req.path} changed since you read it`, changed: [] };
      const pf = c.files.get(abs);
      if (pf && pf.format !== "libconfig") return { ok: false, message: `${req.path}: only libconfig files can be edited`, changed: [] };
      let doc: Document;
      try {
        doc = parseLibconfig(abs);
      } catch (e) {
        return { ok: false, message: `${name}: ${req.path} does not parse: ${(e as Error).message}`, changed: [] };
      }
      const texts = new Map<string, string>();
      const read = (f: string) => texts.get(f) ?? readFileSync(f, "utf8");
      let edit;
      try {
        if (req.hosts?.length && req.op !== "set") throw new Error("Only values can be set per host");
        edit =
          req.op === "remove"
            ? planRemove(doc, req.setting, read)
            : req.hosts?.length
              ? planOverride(doc, req.hosts, req.setting, req.literal as Literal, read)
              : planSet(doc, req.setting, req.literal as Literal, read);
      } catch (e) {
        return { ok: false, message: `${name}: ${(e as Error).message}`, changed: [] };
      }
      this.inside(c, relative(c.root, edit.file)); // the edit must stay in this checkout
      const before = read(edit.file);
      const after = applyEdit(before, edit);
      texts.set(edit.file, after);
      // Verify: the file still parses and the setting now is what was asked.
      try {
        const check = parseLibconfig(abs, { read });
        if (req.hosts?.length) {
          const expected = formatLiteral(req.literal as Literal);
          for (const host of req.hosts) {
            const v = hostLookup(check.root, host, req.setting);
            if (!v || valueText(v).replace(/^"(.*)"$/, "$1") !== expected.replace(/^"(.*)"$/, "$1"))
              throw new Error(`${host} would not get the value`);
          }
        } else {
          const v = lookup(check.root, req.setting);
          if (req.op === "remove" ? v !== undefined : !v) throw new Error("the setting did not change as asked");
          if (req.op === "set" && v && !sameValue(v, req.literal as Literal)) throw new Error("the setting did not get the value asked for");
        }
      } catch (e) {
        return { ok: false, message: `${name}: the edit was not applied: ${(e as Error).message}`, changed: [] };
      }
      changes.push({ file: edit.file, before, after });
    }
    for (const ch of changes) writeAtomic(ch.file, ch.after);
    this.undoStack.push(changes);
    this.redoStack = [];
    this.track(changes);
    this.reload();
    return { ok: true, changed: changes.map((ch) => this.describe(ch)) };
  }

  private describe(ch: Change): { cluster: string; path: string; hash: string } {
    const c = [...this.clusters.values()].find((x) => ch.file.startsWith(`${x.root}/`))!;
    return { cluster: c.spec.name, path: relative(c.root, ch.file), hash: hash(ch.after) };
  }

  private track(changes: Change[]): void {
    for (const ch of changes) {
      const d = this.describe(ch);
      const set = this.edited.get(d.cluster) ?? new Set<string>();
      set.add(d.path);
      this.edited.set(d.cluster, set);
    }
  }

  /** Undo or redo the last edit, unless the files changed meanwhile. */
  undo(redo = false): EditResult {
    const from = redo ? this.redoStack : this.undoStack;
    const to = redo ? this.undoStack : this.redoStack;
    const changes = from.at(-1);
    if (!changes) return { ok: false, message: `Nothing to ${redo ? "redo" : "undo"}`, changed: [] };
    for (const ch of changes) {
      const current = existsSync(ch.file) ? readFileSync(ch.file, "utf8") : "";
      if (current !== (redo ? ch.before : ch.after))
        return { ok: false, conflict: true, message: `${ch.file} changed outside the editor`, changed: [] };
    }
    for (const ch of changes) {
      if (!redo && ch.created) unlinkSync(ch.file);
      else writeAtomic(ch.file, redo ? ch.after : ch.before);
    }
    from.pop();
    to.push(changes);
    this.reload();
    return {
      ok: true,
      changed: changes.map((ch) => ({ ...this.describe(ch), hash: hash(redo ? ch.after : ch.before) })),
    };
  }

  gridProducers(clusterName: string): GridProducersDto {
    const c = this.cluster(clusterName);
    const files = findProducerFiles(c, this.mapper);
    return {
      cluster: clusterName,
      engineFiles: files.engine.map((f) => relative(c.root, f)),
      loaderFiles: files.loader.map((f) => relative(c.root, f)),
      producers: producerStatus(files),
    };
  }

  /** Adds a grid producer to, or removes it from, both producer lists; all clusters or none. */
  gridProducer(req: GridProducerRequest): EditResult {
    const changes: Change[] = [];
    for (const name of [req.cluster, ...(req.alsoClusters ?? [])]) {
      const c = this.cluster(name);
      const files = findProducerFiles(c, this.mapper);
      for (const f of [...files.engine, ...files.loader]) this.inside(c, relative(c.root, f));
      let edits;
      try {
        edits =
          req.op === "add"
            ? planAddProducer(files, req.name, req.geometries ?? [], req.fields ?? "1;1;1")
            : planRemoveProducer(files, req.name);
      } catch (e) {
        return { ok: false, message: `${name}: ${(e as Error).message}`, changed: [] };
      }
      for (const file of new Set(edits.map((e) => e.file))) {
        const before = readFileSync(file, "utf8");
        changes.push({ file, before, after: applyEdits(before, edits.filter((e) => e.file === file)) });
      }
    }
    for (const ch of changes) writeAtomic(ch.file, ch.after);
    this.undoStack.push(changes);
    this.redoStack = [];
    this.track(changes);
    this.reload();
    return { ok: true, changed: changes.map((ch) => this.describe(ch)) };
  }

  gridMappings(clusterName: string): GridMappingsDto {
    const c = this.cluster(clusterName);
    const hosts = new Set<string>();
    for (const role of c.roles)
      for (const [host, { modules }] of role.perHost)
        if (host && modules.some((m) => m.section === "engines" && m.name === "grid" && !m.disabled)) hosts.add(host);
    return { cluster: clusterName, files: findMappingFiles(c, this.mapper).map((f) => relative(c.root, f)), hosts: [...hosts].sort() };
  }

  /** The automatic mapping lines of a host (or pasted ones) against the mapping files. */
  async planMappings(req: MappingPlanRequest): Promise<MappingPlanDto> {
    const c = this.cluster(req.cluster);
    const files = findMappingFiles(c, this.mapper);
    const definitions = findParameterDefinitions(c, this.mapper);
    const byType = new Map<string, string[]>();
    if (req.host) {
      const role = c.roles.find((r) => r.perHost.has(req.host!));
      if (!role) throw new UserError(`${req.host} is not a host of ${req.cluster}`);
      const main = role.perHost.get(req.host)!.file.libconfig;
      const port = main ? hostLookup(main.root, req.host, "port") : undefined;
      const base = (this.liveUrl ?? "http://{host}:{port}")
        .replace("{host}", req.host)
        .replace("{port}", port?.kind === "scalar" ? String(port.value) : "8080");
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        const r = await fetch(`${base}/admin?what=gridmappingupdates&format=json`, { signal: controller.signal });
        if (!r.ok) throw new UserError(`${base}: HTTP ${r.status}; the server needs the grid engine's gridmappingupdates request`);
        const rows = (await r.json()) as Array<Record<string, unknown>>;
        for (const row of rows) {
          const type = String(row.Type ?? "");
          byType.set(type, [...(byType.get(type) ?? []), String(row.Line ?? "")]);
        }
      } catch (e) {
        if (e instanceof UserError) throw e;
        throw new UserError(`${base}: ${(e as Error).message}`);
      } finally {
        clearTimeout(timer);
      }
    } else {
      if (!req.text || !req.type) throw new UserError("Give a host, or the lines and their type");
      byType.set(req.type, req.text.split("\n"));
    }
    const result: MappingPlanDto = { files: [], unmatched: [] };
    for (const [type, lines] of byType) {
      const target = mappingFileForType(files, type);
      if (!target) {
        result.unmatched.push({ type, lines: lines.length });
        continue;
      }
      const text = readFileSync(target, "utf8");
      const plan = planMappingMerge(text, lines, {
        definitions,
        otherFiles: files.filter((f) => f !== target).map((f) => ({ name: relative(c.root, f), text: readFileSync(f, "utf8") })),
      });
      result.files.push({ type, path: relative(c.root, target), hash: hash(text), items: plan.items });
    }
    return result;
  }

  /** Inserts the chosen mapping lines; verifies that every existing line stays, in order. */
  mergeMappingLines(req: MappingMergeRequest): EditResult {
    const c = this.cluster(req.cluster);
    const file = this.inside(c, req.path);
    if (!findMappingFiles(c, this.mapper).includes(file)) return { ok: false, message: `${req.path} is not a mapping file of the grid engine`, changed: [] };
    const before = readFileSync(file, "utf8");
    if (hash(before) !== req.hash) return { ok: false, conflict: true, message: `${req.path} changed since it was read`, changed: [] };
    let after: string;
    try {
      after = mergeMappings(before, req.choices);
    } catch (e) {
      return { ok: false, message: (e as Error).message, changed: [] };
    }
    const added = new Set(req.choices.map((ch) => ch.line));
    const kept = after.split("\n").filter((l) => !added.has(l));
    if (kept.join("\n") !== before.split("\n").join("\n"))
      return { ok: false, message: "the merge would have changed existing lines; nothing was written", changed: [] };
    writeAtomic(file, after);
    const changes: Change[] = [{ file, before, after }];
    this.undoStack.push(changes);
    this.redoStack = [];
    this.track(changes);
    this.reload();
    return { ok: true, changed: changes.map((ch) => this.describe(ch)) };
  }

  /** Settings that differ between clusters in files with the same path. */
  drift(): DriftDto[] {
    const byPath = new Map<string, Map<string, ParsedFile>>();
    for (const c of this.clusters.values()) {
      for (const pf of c.files.values()) {
        if (!pf.libconfig || !pf.file.startsWith(`${c.root}/`)) continue;
        const rel = relative(c.root, pf.file);
        const m = byPath.get(rel) ?? new Map<string, ParsedFile>();
        m.set(c.spec.name, pf);
        byPath.set(rel, m);
      }
    }
    const out: DriftDto[] = [];
    for (const [rel, files] of byPath) {
      if (files.size < 2) continue;
      const values = new Map<string, Record<string, string | null>>();
      for (const [cluster, pf] of files) {
        walkScalars(pf.libconfig!.root, (s, path) => {
          if (s.loc.file !== pf.file) return;
          const rec = values.get(path) ?? {};
          rec[cluster] = s.value instanceof Secret ? `<secret ${s.value.fingerprint.slice(0, 4)}>` : valueText(s);
          values.set(path, rec);
        });
      }
      for (const [setting, rec] of values) {
        for (const cluster of files.keys()) rec[cluster] ??= null;
        if (new Set(Object.values(rec)).size > 1) out.push({ path: rel, setting, values: rec });
      }
    }
    return out.sort((a, b) => a.path.localeCompare(b.path) || a.setting.localeCompare(b.setting));
  }

  git(clusterName: string): GitDto {
    const c = this.cluster(clusterName);
    const diff = git(c.root, ["diff", "--no-color"])
      .split("\n")
      .map((l) => (/^[-+ ]/.test(l) && !/^(\+\+\+|---) /.test(l) ? l[0] + maskLines(l.slice(1)) : l))
      .join("\n");
    return {
      cluster: clusterName,
      branch: git(c.root, ["branch", "--show-current"]).trim(),
      status: git(c.root, ["status", "--porcelain"]).split("\n").filter(Boolean),
      log: git(c.root, ["log", "--oneline", "-8", "--no-color"]).split("\n").filter(Boolean),
      diff,
    };
  }

  /**
   * Commits the files changed through the editor on a topic branch (created if needed). Never
   * commits to main or master; pushes only when the server allows it, with an explicit refspec.
   */
  commit(clusterName: string, branch: string, message: string, push: boolean): { ok: boolean; message: string } {
    const c = this.cluster(clusterName);
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,100}$/.test(branch) || branch.includes(".."))
      return { ok: false, message: "Invalid branch name" };
    if (["main", "master"].includes(branch)) return { ok: false, message: "Commit to a topic branch, not to main or master" };
    if (!message.trim()) return { ok: false, message: "A commit message is needed" };
    const files = [...(this.edited.get(clusterName) ?? [])];
    if (files.length === 0) return { ok: false, message: "No edits to commit" };
    const current = git(c.root, ["branch", "--show-current"]).trim();
    if (current !== branch) {
      const exists = git(c.root, ["branch", "--list", branch]).trim() !== "";
      git(c.root, exists ? ["switch", branch] : ["switch", "-c", branch]);
    }
    git(c.root, ["add", "--", ...files]);
    git(c.root, ["commit", "-q", "-m", message, "--", ...files]);
    this.edited.delete(clusterName);
    let pushed = "";
    if (push) {
      if (!this.allowPush) return { ok: false, message: "Committed; pushing is not enabled on this server" };
      git(c.root, ["push", "-u", "origin", `${branch}:refs/heads/${branch}`]);
      pushed = " and pushed";
    }
    this.reload();
    return { ok: true, message: `Committed ${files.length} file(s) on ${branch}${pushed}` };
  }
}
