import type { Document, Group, Scalar, Value } from "../libconfig/tree.js";
import { lookup } from "../libconfig/tree.js";
import { Secret } from "../secrets.js";
import type { Level, Loc } from "../types.js";
import { isRef, type GroupNode, type Node, type RefersTo, type ScalarNode, type Schema } from "./types.js";

/** A schema finding before it is attached to a cluster. */
export interface SchemaIssue {
  rule: string;
  level: Level;
  message: string;
  loc: Loc;
  /** Setting path, for matching the same issue in other clusters. */
  path: string;
}

const DURATION_ISO = /^P(?!$)(\d+Y)?(\d+M)?(\d+W)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+(\.\d+)?S)?)?$/;
const DURATION_OLD = /^([+-]?)(\d+)([smhdwy]?)$/i;

/** Seconds in a duration as Fmi::TimeParser::parse_duration reads it, or undefined if invalid. */
export function durationSeconds(text: string): number | undefined {
  const iso = DURATION_ISO.exec(text);
  if (iso) {
    const n = (i: number) => Number((iso[i] ?? "0").replace(/[A-Z]$/, "") || 0);
    return ((n(1) * 365 + n(2) * 30 + n(3) * 7 + n(4)) * 24 + n(6)) * 3600 + n(7) * 60 + n(8);
  }
  const old = DURATION_OLD.exec(text);
  if (!old) return undefined;
  const unit = { s: 1, m: 60, h: 3600, d: 86400, w: 604800, y: 31536000, "": 60 }[old[3].toLowerCase()]!;
  return (old[1] === "-" ? -1 : 1) * Number(old[2]) * unit;
}

const TYPE_WORDS: Record<string, string> = {
  int: "an integer",
  int64: "a 64-bit integer (with an L suffix, e.g. 1000L)",
  float: "a floating point number (with a decimal point, e.g. 50.0)",
  bool: "a boolean (true or false)",
  string: "a string",
  group: "a group { ... }",
  list: "a list ( ... )",
  array: "an array [ ... ]",
};

/** grid-files values are text: no L suffix or decimal point is needed. */
const GRID_TYPE_WORDS: Record<string, string> = {
  ...TYPE_WORDS,
  int64: "a 64-bit integer",
  float: "a number",
  bool: "a boolean (true, false, yes or no)",
};

function describe(value: Value): string {
  if (value.kind === "scalar") return TYPE_WORDS[value.type] ?? value.type;
  return TYPE_WORDS[value.kind];
}

function show(value: unknown): string {
  return typeof value === "string" ? JSON.stringify(value) : String(value);
}

function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/** Known names close to an unknown one: small edit distance, or the same first word. */
function suggest(name: string, known: string[]): string[] {
  const lower = name.toLowerCase();
  const word = lower.split(/[_-]/)[0];
  return known
    .filter((k) => {
      const kl = k.toLowerCase();
      return distance(lower, kl) <= Math.max(1, Math.floor(lower.length / 4)) || (word.length >= 4 && kl.split(/[_-]/)[0] === word);
    })
    .slice(0, 3);
}

/** Names another module defines, or undefined when that module is not configured. */
export type NameResolver = (ref: RefersTo) => Set<string> | undefined;

/** Checks paths in the checkout (pathBase file-dir and include-dir); absent = paths are not checked. */
export type PathChecker = (path: string) => boolean;

class Validator {
  readonly issues: SchemaIssue[] = [];
  resolver?: NameResolver;
  pathExists?: PathChecker;
  includeDir = "";
  /** Inside elements that repeat (list items, producers, modules): defaults are not reported there. */
  private repeated = 0;

  private inRepeated(fn: () => void): void {
    this.repeated++;
    try {
      fn();
    } finally {
      this.repeated--;
    }
  }

  constructor(
    private readonly schema: Schema,
    private readonly defs: Record<string, Node>,
    private readonly label: string,
    private readonly mode: "libconfig" | "gridconf" = "libconfig",
  ) {}

  /** Whether a scalar of this type is read correctly as the node's type. */
  private compatible(s: Scalar, type: string): boolean {
    if (this.mode === "libconfig") return s.type === type;
    // grid-files: everything is text; numbers and booleans must not be quoted.
    switch (type) {
      case "string":
        return true;
      case "int":
      case "int64":
        return s.type === "int" || s.type === "int64";
      case "float":
        return s.type === "int" || s.type === "int64" || s.type === "float";
      case "bool":
        return s.type === "bool";
      default:
        return false;
    }
  }

  private memberNode(settings: Record<string, Node>, name: string): Node | undefined {
    if (settings[name] || this.mode === "libconfig") return settings[name];
    const lower = name.toLowerCase();
    const key = Object.keys(settings).find((k) => k.toLowerCase() === lower);
    return key ? settings[key] : undefined;
  }

  private emit(rule: string, level: Level, message: string, loc: Loc, path: string) {
    this.issues.push({ rule, level, message, loc, path });
  }

  resolve(node: Node): Node {
    let n = node;
    for (let depth = 0; isRef(n); depth++) {
      const target = this.defs[n.$ref];
      if (!target || depth > 20) throw new Error(`${this.schema.module}: unknown $ref ${n.$ref}`);
      // Attributes on the reference (doc, default, ...) override the target's.
      const { $ref: _ref, ...rest } = n;
      n = { ...target, ...rest } as Node;
    }
    return n;
  }

  /** True if the value has the node's shape (for oneOf), without reporting. */
  private fits(value: Value, raw: Node): boolean {
    const node = this.resolve(raw);
    if ("type" in node) {
      switch (node.type) {
        case "group":
          return value.kind === "group";
        case "list":
        case "array":
          return value.kind === node.type && value.items.every((i) => this.fits(i, node.items));
        case "oneOf":
          return node.options.some((o) => this.fits(value, o));
        case "overrides":
          return value.kind === "list";
        default:
          return value.kind === "scalar" && this.compatible(value, node.type);
      }
    }
    return false;
  }

  value(value: Value, raw: Node, path: string, loc: Loc): void {
    const node = this.resolve(raw);
    if (node.removed) {
      this.emit("removed-setting", node.removedLevel ?? "warning", `${path} is no longer read by ${this.label}: ${node.removed}`, loc, path);
      return;
    }
    if (node.deprecated)
      this.emit("deprecated-setting", "notice", `${path} is deprecated in ${this.label}: ${node.deprecated}`, loc, path);
    if (!("type" in node)) return;
    switch (node.type) {
      case "oneOf": {
        const match = node.options.find((o) => this.fits(value, o));
        if (match) this.value(value, match, path, loc);
        else {
          const expected = node.options.map((o) => {
            const r = this.resolve(o);
            return "type" in r ? (TYPE_WORDS[r.type] ?? r.type) : "?";
          });
          this.emit("setting-type", "error", `${path} is ${describe(value)}, but ${this.label} expects ${expected.join(" or ")}`, loc, path);
        }
        return;
      }
      case "group":
        if (value.kind !== "group") this.typeError(value, "group", path, loc);
        else this.group(value, node, path);
        return;
      case "list":
      case "array":
        if (value.kind !== node.type) {
          this.typeError(value, node.type, path, loc);
          return;
        }
        if (node.minItems !== undefined && value.items.length < node.minItems)
          this.emit("setting-range", "error", `${path} needs at least ${node.minItems} element(s)`, loc, path);
        if (node.maxItems !== undefined && value.items.length > node.maxItems)
          this.emit("setting-range", "error", `${path} accepts at most ${node.maxItems} element(s)`, loc, path);
        this.inRepeated(() => value.items.forEach((item, i) => this.value(item, node.items, `${path}.[${i}]`, item.loc)));
        return;
      case "overrides":
        this.overrides(value, path, loc);
        return;
      default:
        if (value.kind !== "scalar" || !this.compatible(value, node.type)) this.typeError(value, node.type, path, loc);
        else this.scalar(value, node, path);
    }
  }

  private typeError(value: Value, expected: string, path: string, loc: Loc) {
    if (this.mode === "gridconf") {
      const quoted = value.kind === "scalar" && (value as { quoted?: boolean }).quoted;
      const what = value.kind === "scalar" ? (quoted ? "quoted text" : `the text ${show(value.value)}`) : describe(value);
      const effect =
        quoted ? "grid-files refuses quoted numbers and booleans, so the module fails to start"
        : expected === "bool" ? "grid-files accepts only true/false/yes/no and fails otherwise"
        : "grid-files reads text that is not a number as 0";
      this.emit("setting-type", quoted || expected === "bool" ? "error" : "warning", `${path} is ${what}, but ${this.label} reads it as ${GRID_TYPE_WORDS[expected] ?? expected}; ${effect}`, loc, path);
      return;
    }
    this.emit(
      "setting-type",
      "error",
      `${path} is ${describe(value)}, but ${this.label} reads it as ${TYPE_WORDS[expected] ?? expected}; libconfig does not convert types, so the module fails to start`,
      loc,
      path,
    );
  }

  private scalar(s: Scalar, node: ScalarNode, path: string) {
    if (s.value instanceof Secret) return;
    const v = s.value;
    if (node.enum) {
      const ok = node.enum.some((e) =>
        node.enumIgnoreCase && typeof e === "string" && typeof v === "string" ? e.toLowerCase() === v.toLowerCase() : e === v,
      );
      if (!ok)
        this.emit("setting-value", "error", `${path} = ${show(v)} is not one of ${node.enum.map(show).join(", ")}`, s.loc, path);
    }
    if (typeof v === "number") {
      const level = node.rangeLevel ?? "warning";
      if (node.min !== undefined && v < node.min)
        this.emit("setting-range", level, `${path} = ${v} is below the minimum ${node.min}${node.unit ? ` ${node.unit}` : ""}`, s.loc, path);
      if (node.max !== undefined && v > node.max)
        this.emit("setting-range", level, `${path} = ${v} is above the maximum ${node.max}${node.unit ? ` ${node.unit}` : ""}`, s.loc, path);
    }
    if (typeof v === "string" && node.format) this.format(v, node, path, s.loc);
    if (typeof v === "string" && node.refersTo && this.resolver) {
      const ref = node.refersTo;
      const names = this.resolver(ref);
      const cmp = (x: string) => (ref.ignoreCase ? x.toLowerCase() : x);
      if (names && !ref.allow?.includes(v) && ![...names].some((n) => cmp(n) === cmp(v)))
        this.emit("unknown-reference", "warning", `${path} = ${show(v)} is not defined in ${ref.module} (${ref.names})`, s.loc, path);
    }
  }

  private format(v: string, node: ScalarNode, path: string, loc: Loc) {
    switch (node.format) {
      case "duration": {
        const secs = durationSeconds(v);
        if (secs === undefined)
          this.emit("setting-value", "error", `${path} = ${show(v)} is not a duration (PT1H, 30m, 2d, ...)`, loc, path);
        else if (node.minSeconds !== undefined && secs < node.minSeconds)
          this.emit("setting-range", node.rangeLevel ?? "warning", `${path} = ${show(v)} is shorter than ${node.minSeconds} seconds`, loc, path);
        return;
      }
      case "regex":
        try {
          new RegExp(v);
        } catch {
          this.emit("setting-value", "warning", `${path} = ${show(v)} may not be a valid regular expression`, loc, path);
        }
        return;
      case "threads":
        if (!/^\d+%?$/.test(v)) this.emit("setting-value", "error", `${path} = ${show(v)} is not a thread count or a percentage`, loc, path);
        return;
      case "path": {
        if (!this.pathExists || !v || /\$\(|%\(/.test(v)) return;
        const base = node.pathBase === "file-dir" ? loc.file.replace(/\/[^/]*$/, "") : node.pathBase === "include-dir" ? this.includeDir : undefined;
        if (!base || v.startsWith("/")) return;
        const full = `${base}/${v}`;
        if (!this.pathExists(full))
          this.emit(
            "missing-path",
            "warning",
            `${path} = ${show(v)} does not exist relative to ${node.pathBase === "file-dir" ? "the file with the setting" : "the main file's directory"}`,
            loc,
            path,
          );
        return;
      }
      case "size":
        if (!/^\d+(\.\d+)?\s*[kKmMgGtT]?[bB]?$/.test(v)) this.emit("setting-value", "error", `${path} = ${show(v)} is not a size`, loc, path);
        return;
      default:
        return;
    }
  }

  group(group: Group, node: GroupNode, path: string) {
    const settings = node.settings ?? {};
    const join = (name: string) => (path ? `${path}.${name}` : name);
    const namedNames = new Set<string>();
    if (node.named) {
      const list = lookup(group, node.named.namesFrom);
      if (list && (list.kind === "array" || list.kind === "list")) {
        for (const item of list.items) {
          if (item.kind !== "scalar" || typeof item.value !== "string") continue;
          namedNames.add(item.value);
          if (!group.members.some((m) => m.name === item.value))
            this.emit("missing-setting", "error", `settings for ${item.value}, listed in ${node.named.namesFrom}, are missing`, item.loc, join(item.value));
        }
      }
    }
    for (const m of group.members) {
      const p = join(m.name);
      const known = this.memberNode(settings, m.name);
      if (known) this.value(m.value, known, p, m.loc);
      else if (node.named && namedNames.has(m.name)) this.inRepeated(() => this.value(m.value, node.named!.node, p, m.loc));
      else if (node.map) {
        if (node.map.keyPattern && !new RegExp(node.map.keyPattern).test(m.name))
          this.emit("unknown-setting", "warning", `${p}: the name does not match ${node.map.keyPattern}`, m.loc, p);
        this.inRepeated(() => this.value(m.value, node.map!.node, p, m.loc));
      } else if (node.named && this.fits(m.value, node.named.node) && m.value.kind === "group") {
        this.emit(
          "unknown-setting",
          node.named.orphanLevel ?? "warning",
          `${p} looks like settings for ${m.name}, but ${node.named.namesFrom} does not list it, so ${this.label} ignores them`,
          m.loc,
          p,
        );
      } else if (node.additional !== "allow") {
        const similar = suggest(m.name, Object.keys(settings));
        const hint = similar.length ? `; did you mean ${similar.join(" or ")}?` : ": a typo, or no longer used";
        this.emit("unknown-setting", node.additional ?? "warning", `${p} is not a setting of ${this.label}${hint}`, m.loc, p);
      }
    }
    for (const [name, child] of Object.entries(settings)) {
      if (group.members.some((m) => m.name === name || (this.mode === "gridconf" && m.name.toLowerCase() === name.toLowerCase()))) continue;
      this.absent(child, join(name), group.loc);
    }
  }

  /** A setting that is not given: mandatory → error, default → notice. Recurses into groups. */
  private absent(raw: Node, path: string, loc: Loc) {
    const node = this.resolve(raw);
    if (node.removed || node.deprecated) return;
    if (node.mandatory) {
      this.emit("missing-setting", "error", `${path} is mandatory in ${this.label}`, loc, path);
      return;
    }
    if ("type" in node && node.type === "group" && node.settings && node.default === undefined) {
      const children = Object.entries(node.settings).filter(([, c]) => {
        const r = this.resolve(c);
        return !r.removed && !r.deprecated;
      });
      // Mandatory members of an optional group are required only when the group is given.
      if (!this.repeated && children.length > 0)
        this.emit("default-used", "notice", `${path} is not set; ${this.label} uses the defaults of its ${children.length} setting(s)`, loc, path);
      return;
    }
    if (this.repeated) return;
    if (node.default !== undefined || node.defaultDoc) {
      const def = node.defaultDoc ?? show(node.default);
      this.emit("default-used", "notice", `${path} is not set; ${this.label} uses the default ${def}`, loc, path);
    }
  }

  /** spine overrides: only host-overridable settings have an effect. */
  private overrides(value: Value, path: string, loc: Loc) {
    if (value.kind !== "list") {
      this.typeError(value, "list", path, loc);
      return;
    }
    value.items.forEach((entry, i) => {
      const p = `${path}.[${i}]`;
      if (entry.kind !== "group") {
        this.typeError(entry, "group", p, entry.loc);
        return;
      }
      const names = entry.members.find((m) => m.name === "name");
      if (!names) this.emit("missing-setting", "error", `${p}.name (the host names) is missing`, entry.loc, `${p}.name`);
      else if (names.value.kind !== "array" && names.value.kind !== "list") this.typeError(names.value, "array", `${p}.name`, names.loc);
      for (const m of entry.members) {
        if (m.name === "name") continue;
        this.override(m.value, this.schema.root, m.name, p, m.loc);
      }
    });
  }

  private override(value: Value, parent: GroupNode, name: string, overridePath: string, loc: Loc, settingPath = name) {
    const child = parent.settings?.[name] ?? parent.map?.node;
    const p = `${overridePath}.${settingPath}`;
    if (!child) {
      this.emit("unknown-setting", "warning", `${p}: ${settingPath} is not a setting of ${this.label}`, loc, p);
      return;
    }
    const node = this.resolve(child);
    if (node.hostOverride) {
      this.value(value, child, p, loc);
      return;
    }
    if ("type" in node && node.type === "group" && value.kind === "group") {
      for (const m of value.members) this.override(m.value, node, m.name, overridePath, m.loc, `${settingPath}.${m.name}`);
      return;
    }
    this.emit(
      "override-ignored",
      "warning",
      `${p}: ${this.label} does not read ${settingPath} per host, so this override has no effect`,
      loc,
      p,
    );
  }
}

/** Validates a parsed (and variable-expanded) libconfig document against a schema. */
export function validate(
  doc: Document,
  schema: Schema,
  defs: Record<string, Node>,
  resolver?: NameResolver,
  pathExists?: PathChecker,
): SchemaIssue[] {
  const label = schema.module === "server" ? "the server" : schema.module;
  const v = new Validator(schema, defs, label, schema.format === "gridconf" ? "gridconf" : "libconfig");
  v.resolver = resolver;
  v.pathExists = pathExists;
  v.includeDir = doc.file.replace(/\/[^/]*$/, "");
  v.group(doc.root, schema.root, "");
  return v.issues;
}
