import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { GridConfig, parseGridConfig } from "./gridconf/parse.js";
import { ParseError, parseLibconfig } from "./libconfig/parse.js";
import { expandVariables, fixPath, hostLookup, type UnknownVariable } from "./libconfig/spine.js";
import { lookup, type Document, type Group, type Value } from "./libconfig/tree.js";
import { Secret } from "./secrets.js";
import type { Loc } from "./types.js";

/** What the checker is told about one cluster. */
export interface ClusterSpec {
  /** Cluster name, also used to recognise absolute paths into the cluster (".../<name>/..."). */
  name: string;
  /** Checkout directory. */
  root: string;
  /** Absolute directory the checkout is installed to on the servers, if known. */
  installRoot?: string;
  /** Hosts per server role ("backend", "frontend"); derived from $(HOSTNAME) file names if absent. */
  hosts?: Record<string, string[]>;
  /** Environment variables the servers run with. */
  env?: Record<string, string>;
  /** Extra entry points (relative paths) read by programs other than smartmetd. */
  entryPoints?: string[];
  /** Module formats: "engines.grid" → "gridconf" etc. Merged over the defaults. */
  formats?: Record<string, FileFormat>;
}

export type FileFormat = "libconfig" | "gridconf" | "unchecked";

const DEFAULT_FORMATS: Record<string, FileFormat> = {
  "engines.grid": "gridconf",
  "plugins.grid-gui": "gridconf",
  "plugins.grid-admin": "gridconf",
  "plugins.q3": "unchecked",
};

/** A parsed file, or why it could not be parsed. */
export interface ParsedFile {
  file: string;
  format: FileFormat;
  libconfig?: Document;
  grid?: GridConfig;
  error?: ParseError;
  unknownVariables: UnknownVariable[];
  /** How the file is reached, for messages. */
  via: string;
  /** The module whose schema applies: "server" for a role's main file, "engines.querydata", ... */
  module?: string;
}

/** One engine or plugin as one host sees it. */
export interface HostModule {
  section: "engines" | "plugins";
  name: string;
  disabled: boolean;
  /** Absolute path of the module's configuration file, if any. */
  configfile?: string;
  /** The configfile setting as written, after expansion. */
  configfileText?: string;
  loc: Loc;
  format: FileFormat;
}

/** One smartmetd role (backend.conf, frontend.conf, ...) of a cluster. */
export interface Role {
  name: string;
  main: string;
  hosts: string[];
  /** The main file parsed for each host (expansion and overrides differ per host). */
  perHost: Map<string, { file: ParsedFile; modules: HostModule[] }>;
}

/** A string value found in a configuration, with candidate resolutions. */
export interface PathRef {
  value: string;
  name: string;
  loc: Loc;
  /** Absolute candidates in the checkout (or another cluster's checkout), in order of preference. */
  candidates: string[];
  /** The cluster an absolute path points into, if any. */
  pointsInto?: string;
}

export interface Cluster {
  spec: ClusterSpec;
  root: string;
  roles: Role[];
  /** Every parsed file by absolute path. */
  files: Map<string, ParsedFile>;
  /** Files read by programs other than smartmetd (loaders, tools). */
  toolFiles: ParsedFile[];
  refs: PathRef[];
}

/** Maps absolute server paths into checkouts. */
export class PathMapper {
  constructor(private readonly specs: ClusterSpec[]) {}

  /** The checkout file an absolute server path corresponds to, and its cluster. */
  map(path: string): { file: string; cluster: string } | undefined {
    for (const spec of this.specs) {
      const root = resolve(spec.root);
      if (path === root || path.startsWith(`${root}/`)) return { file: path, cluster: spec.name };
      if (spec.installRoot && (path === spec.installRoot || path.startsWith(`${spec.installRoot}/`))) {
        return { file: join(root, relative(spec.installRoot, path)), cluster: spec.name };
      }
    }
    for (const spec of this.specs) {
      const marker = `/${spec.name}/`;
      const i = path.indexOf(marker);
      if (i < 0) continue;
      const file = join(resolve(spec.root), path.slice(i + marker.length));
      if (existsSync(file)) return { file, cluster: spec.name };
    }
    return undefined;
  }

  read = (file: string): string => {
    if (existsSync(file)) return readFileSync(file, "utf8");
    const mapped = this.map(file);
    if (mapped) return readFileSync(mapped.file, "utf8");
    return readFileSync(file, "utf8");
  };
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function stringOf(v: Value | undefined): string | undefined {
  return v?.kind === "scalar" && typeof v.value === "string" ? v.value : undefined;
}

function boolOf(v: Value | undefined): boolean | undefined {
  return v?.kind === "scalar" && typeof v.value === "boolean" ? v.value : undefined;
}

/** Role main files: top-level .conf files with an engines or plugins group. */
function findRoles(root: string): string[] {
  return readdirSync(root)
    .filter((f) => f.endsWith(".conf") && isFile(join(root, f)))
    .filter((f) => /^\s*(engines|plugins)\s*[:=]/m.test(readFileSync(join(root, f), "utf8")))
    .sort();
}

/** Hosts implied by configfile settings with $(HOSTNAME), from the files that exist. */
function discoverHosts(doc: Document, mainDir: string): string[] {
  const hosts = new Set<string>();
  for (const section of ["engines", "plugins"]) {
    const group = lookup(doc.root, section);
    if (group?.kind !== "group") continue;
    for (const m of group.members) {
      if (m.value.kind !== "group") continue;
      const cf = stringOf(lookup(m.value, "configfile"));
      if (!cf || !cf.includes("$(HOSTNAME)")) continue;
      const full = fixPath(cf, { file: join(mainDir, "x"), line: 0 });
      const dir = dirname(full);
      const pattern = basename(full);
      const [before, after] = pattern.split("$(HOSTNAME)");
      if (!existsSync(dir)) continue;
      for (const f of readdirSync(dir)) {
        if (f.startsWith(before) && f.endsWith(after) && f.length > before.length + after.length)
          hosts.add(f.slice(before.length, f.length - after.length));
      }
    }
  }
  return [...hosts].sort();
}

function parseLib(file: string, env: Record<string, string>, read: (f: string) => string, via: string): ParsedFile {
  try {
    const doc = parseLibconfig(file, { read });
    const unknownVariables = expandVariables(doc.root, env);
    return { file, format: "libconfig", libconfig: doc, unknownVariables, via };
  } catch (e) {
    if (e instanceof ParseError) return { file, format: "libconfig", error: e, unknownVariables: [], via };
    throw e;
  }
}

function parseGrid(file: string, env: Record<string, string>, read: (f: string) => string, via: string): ParsedFile {
  try {
    const grid = parseGridConfig(file, { env, read });
    return { file, format: "gridconf", grid, unknownVariables: [], via };
  } catch (e) {
    if (e instanceof ParseError) return { file, format: "gridconf", error: e, unknownVariables: [], via };
    throw e;
  }
}

/** Resolves one module of a role for a host, as spine's Reactor does. */
function hostModule(
  root: Group,
  host: string,
  section: "engines" | "plugins",
  name: string,
  loc: Loc,
  formats: Record<string, FileFormat>,
): HostModule {
  const disabled = boolOf(hostLookup(root, host, `${section}.${name}.disabled`)) ?? false;
  const format = formats[`${section}.${name}`] ?? "libconfig";
  const cfValue = hostLookup(root, host, `${section}.${name}.configfile`);
  const cf = stringOf(cfValue);
  if (cf !== undefined && cfValue) {
    return { section, name, disabled, configfile: fixPath(cf, cfValue.loc), configfileText: cf, loc: cfValue.loc, format };
  }
  // configpath: a directory with host specific files name.host.domain.conf, name.host.conf, name.conf
  const cpValue = hostLookup(root, host, `${section}.${name}.configpath`);
  const cp = stringOf(cpValue);
  if (cp !== undefined && cpValue) {
    const dir = fixPath(cp, cpValue.loc);
    let h = host;
    while (h) {
      const f = join(dir, `${h}.conf`);
      if (existsSync(f)) return { section, name, disabled, configfile: f, configfileText: cp, loc: cpValue.loc, format };
      const dot = h.lastIndexOf(".");
      if (dot < 0) break;
      h = h.slice(0, dot);
    }
    return { section, name, disabled, configfile: join(dir, `${host}.conf`), configfileText: cp, loc: cpValue.loc, format };
  }
  return { section, name, disabled, loc, format };
}

const PATHLIKE = /\.(conf|cfg|csv|json|lua|txt|xml|xsd|html|svg|css|shz|sqlite|db)$/i;

function collectRefs(pf: ParsedFile, rootDir: string, mapper: PathMapper, ownCluster: string, refs: PathRef[]): void {
  const ownRoot = `${rootDir}/`;
  const add = (value: string, name: string, loc: Loc) => {
    if (!loc.file.startsWith(ownRoot)) return; // a file of another cluster, included from here
    if (!value.includes("/") && !PATHLIKE.test(value)) return;
    if (/^[a-z]+:\/\//i.test(value) || value.includes("$(") || value.includes("%(")) return;
    if (/\s/.test(value.trim()) || value.length > 512) return;
    const candidates: string[] = [];
    let pointsInto: string | undefined;
    if (value.startsWith("/")) {
      const mapped = mapper.map(value);
      if (mapped) {
        candidates.push(mapped.file);
        if (mapped.cluster !== ownCluster) pointsInto = mapped.cluster;
      }
    } else {
      candidates.push(resolve(dirname(loc.file), value), resolve(rootDir, value), resolve(dirname(pf.file), value));
    }
    refs.push({ value, name, loc, candidates, pointsInto });
  };
  if (pf.libconfig) {
    const visit = (v: Value, name: string) => {
      if (v.kind === "scalar") {
        if (typeof v.value === "string") add(v.value, name, v.loc);
      } else if (v.kind === "group") for (const m of v.members) visit(m.value, m.name);
      else for (const item of v.items) visit(item, name);
    };
    visit(pf.libconfig.root, "");
  }
  for (const inc of pf.libconfig?.includes ?? pf.grid?.includes ?? []) add(inc.target, "@include", inc.loc);
  if (pf.grid) {
    for (const a of pf.grid.attributes) {
      if (a.value instanceof Secret || a.value === "") continue;
      let v: string | Secret;
      try {
        v = pf.grid.value(a);
      } catch {
        continue; // unknown variables are reported where the value is used
      }
      // Top-level VARIABLE = "..." lines define values for $(VARIABLE); they are not uses.
      if (/^[A-Z][A-Z0-9_]*$/.test(a.name)) continue;
      if (typeof v === "string") add(v, a.name.split(".").filter((p) => !/^\d+$/.test(p)).at(-1) ?? a.name, a.loc);
    }
  }
}

/** Loads a cluster: every role, every host, every module configuration and tool configuration. */
export function loadCluster(spec: ClusterSpec, mapper: PathMapper): Cluster {
  const root = resolve(spec.root);
  const formats = { ...DEFAULT_FORMATS, ...(spec.formats ?? {}) };
  const files = new Map<string, ParsedFile>();
  const roles: Role[] = [];
  const read = mapper.read;
  const baseEnv = spec.env ?? {};

  const parseModule = (m: HostModule, env: Record<string, string>, via: string) => {
    if (m.configfile) m.configfile = resolve(m.configfile);
    if (!m.configfile || files.has(m.configfile) || m.format === "unchecked") return;
    if (!existsSync(m.configfile)) return;
    const pf = m.format === "gridconf" ? parseGrid(m.configfile, env, read, via) : parseLib(m.configfile, env, read, via);
    pf.module = `${m.section}.${m.name}`;
    files.set(m.configfile, pf);
  };

  for (const mainName of findRoles(root)) {
    const main = join(root, mainName);
    const roleName = mainName.replace(/\.conf$/, "");
    const probe = parseLib(main, baseEnv, read, mainName);
    let hosts = spec.hosts?.[roleName];
    if (!hosts) {
      const raw = (() => {
        try {
          return parseLibconfig(main, { read });
        } catch {
          return undefined;
        }
      })();
      hosts = raw ? discoverHosts(raw, root) : [];
    }
    if (hosts.length === 0) hosts = [""];
    const role: Role = { name: roleName, main, hosts, perHost: new Map() };
    for (const host of hosts) {
      const env = host ? { ...baseEnv, HOSTNAME: host } : baseEnv;
      const pf = host ? parseLib(main, env, read, mainName) : probe;
      pf.module = "server";
      const modules: HostModule[] = [];
      if (pf.libconfig) {
        for (const section of ["engines", "plugins"] as const) {
          const group = lookup(pf.libconfig.root, section);
          if (group?.kind !== "group") continue;
          for (const m of group.members) {
            if (m.value.kind !== "group") continue;
            const hm = hostModule(pf.libconfig.root, host, section, m.name, m.loc, formats);
            modules.push(hm);
            parseModule(hm, env, `${roleName} ${section}.${m.name}`);
          }
        }
      }
      role.perHost.set(host, { file: pf, modules });
    }
    files.set(main, role.perHost.get(hosts[0])!.file);
    roles.push(role);
  }

  // Tool configurations: grid-format files defining smartmet.tools.* settings, plus entry points.
  const toolFiles: ParsedFile[] = [];
  const candidates = new Set<string>((spec.entryPoints ?? []).map((p) => join(root, p)));
  for (const f of listFiles(root)) {
    if (!/\.cfg$/.test(f)) continue;
    const text = readFileSync(f, "utf8");
    if (/^\s*smartmet\.tools\.|(^|[{\s])tools\s*:/m.test(text)) candidates.add(f);
  }
  for (const f of [...candidates].sort()) {
    if (files.has(f)) continue;
    const pf = parseGrid(f, baseEnv, read, "tool configuration");
    toolFiles.push(pf);
    files.set(f, pf);
  }

  // Configuration files named inside grid configurations (grid-files.conf and the like).
  for (let added = true; added; ) {
    added = false;
    for (const pf of [...files.values()]) {
      for (const a of pf.grid?.attributes ?? []) {
        if (!/(^|\.)configFile$/i.test(a.name)) continue;
        let v: string | Secret;
        try {
          v = pf.grid!.value(a);
        } catch {
          continue;
        }
        if (typeof v !== "string") continue;
        const found = existsSync(v) ? v : mapper.map(v)?.file;
        const target = found ? resolve(found) : undefined;
        if (!target || files.has(target) || !existsSync(target)) continue;
        const parsed = parseGrid(target, baseEnv, read, `${a.name} in ${relative(root, pf.file)}`);
        // smartmet.library.grid-files.configFile names the grid-files library configuration.
        if (/(^|\.)grid-files\.configFile$/i.test(a.name)) parsed.module = "libraries.grid-files";
        files.set(target, parsed);
        added = true;
      }
    }
  }

  const refs: PathRef[] = [];
  for (const pf of files.values()) collectRefs(pf, root, mapper, spec.name, refs);

  return { spec, root, roles, files, toolFiles, refs };
}

/** Every regular file below a directory, skipping .git. */
export function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git") continue;
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(p));
    else if (entry.isFile()) out.push(p);
  }
  return out;
}
