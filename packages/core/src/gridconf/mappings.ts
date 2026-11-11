/**
 * Grid engine parameter mapping files (mapping_fmi.csv etc.) and merging the engine's
 * automatically written mapping lines (mappingUpdateFile, "auto" files) into them.
 *
 * When a query names no level, the query server uses the first search enabled (E) mapping of
 * a (producer, name, geometry) group that has data, in file order. So where a line goes
 * decides the default level. The level preferences below are those of the gridmappings.py
 * lint script: a group is in rule order when better levels come first.
 */

// Field indexes of a mapping line
export const F = {
  PRODUCER: 0,
  NAME: 1,
  KEYTYPE: 2,
  KEY: 3,
  GEOMETRY: 4,
  LEVELIDTYPE: 5,
  LEVELID: 6,
  LEVEL: 7,
  AREA: 8,
  TIME: 9,
  LEVELINTERP: 10,
  GROUPFLAGS: 11,
  SEARCH: 12,
} as const;
const MIN_FIELDS = 13;

export const LEVEL_NAMES: Record<number, string> = {
  1: "ground", 2: "pressure", 3: "hybrid", 4: "altitude", 5: "top of atmosphere", 6: "height",
  7: "mean sea level", 8: "entire atmosphere", 9: "depth below land", 10: "depth",
  11: "pressure difference", 12: "max theta-e", 13: "height layer", 14: "depth layer",
  15: "isothermal", 16: "max wind", 18: "generalized", 19: "mixing layer", 20: "tropopause",
};

/** Level preferences by parameter: patterns, then preferred levels best first ("=" joins equals). */
export const DEFAULT_RULES = `
T-K TD-K RH-PRCNT Q-KGKG TP-K *-T-K *-TD-K TMAX*-K TMIN*-K   6:2  6:0=1:0
FF-MS DD-D U-MS V-MS FFG*-MS *-FF-MS *-DD-D *-U-MS *-V-MS     6:10 6:0=1:0
*                                    6:0=1:0=7:0=8:0=9:*=10:*  6:*
last  2:* 3:* 4:* 13:* 11:* 12:* 16:* 18:* 19:* 5:* 20:*
`;

/** Parameters that must use nearest neighbour (2) area interpolation (or a method >= 500). */
export const DIRECTION_PATTERNS = ["DD-D", "*-DD-D", "DW*-D", "DPW-D", "*WDIR*-D", "*DIR-D"];

type Spec = [number, number | null];

function glob(pattern: string, text: string): boolean {
  const re = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
  return re.test(text);
}

export class Rules {
  private rows: Array<[string[], Spec[][]]> = [];
  private last: Spec[][] = [];

  constructor(text = DEFAULT_RULES) {
    for (const raw of text.split("\n")) {
      const line = raw.split("#")[0].trim();
      if (!line) continue;
      const tokens = line.split(/\s+/);
      const patterns = tokens.filter((t) => !t.includes(":"));
      const levels = tokens.filter((t) => t.includes(":")).map((t) => t.split("=").map(parseSpec));
      if (patterns.length === 1 && patterns[0] === "last") this.last = levels;
      else this.rows.push([patterns, levels]);
    }
  }

  /** Smaller is better; `fileOrder` when equal levels keep the file order. */
  rank(param: string, levelId: number, level: number): { rank: number; fileOrder: boolean } {
    const row = this.rows.find(([patterns]) => patterns.some((p) => glob(p, param)));
    if (row) {
      const i = row[1].findIndex((specs) => specs.some((s) => matches(s, levelId, level)));
      if (i >= 0) return { rank: i, fileOrder: row[1][i].length > 1 };
    }
    const j = this.last.findIndex((specs) => specs.some((s) => matches(s, levelId, level)));
    if (j >= 0) return { rank: 1000 + j, fileOrder: false };
    return { rank: 500, fileOrder: false };
  }
}

function parseSpec(token: string): Spec {
  const [id, lev] = token.split(":");
  return [Number(id), lev === "*" ? null : Number(lev)];
}

function matches(spec: Spec, levelId: number, level: number): boolean {
  return spec[0] === levelId && (spec[1] === null || spec[1] === level);
}

export interface MappingLine {
  /** Line number (1-based) in its file. */
  lineno: number;
  text: string;
  fields: string[];
  valid: boolean;
  levelId: number | null;
  /** Numeric level; Infinity for "*" and other non-numbers. */
  level: number;
}

function toLine(text: string, lineno: number): MappingLine {
  const fields = text.split(";");
  const lid = Number(fields[F.LEVELID]);
  const lev = Number(fields[F.LEVEL]);
  return {
    lineno,
    text,
    fields,
    valid: fields.length >= MIN_FIELDS && /^-?\d+$/.test(fields[F.LEVELID] ?? ""),
    levelId: Number.isInteger(lid) && fields[F.LEVELID] !== "" ? lid : null,
    level: fields[F.LEVEL] !== "" && Number.isFinite(lev) ? lev : Infinity,
  };
}

/** The data lines of a mapping file (comments and blank lines are not mappings). */
export function parseMappings(text: string): MappingLine[] {
  return text
    .split("\n")
    .map((l, i) => [l.replace(/\r$/, ""), i + 1] as const)
    .filter(([l]) => l.trim() !== "" && !l.startsWith("#"))
    .map(([l, n]) => toLine(l, n));
}

const groupOf = (m: MappingLine) => `${m.fields[F.PRODUCER]};${m.fields[F.NAME]};${m.fields[F.GEOMETRY]}`;
const sortGroupOf = (m: MappingLine): [string, string] => [`${m.fields[F.PRODUCER]};${m.fields[F.NAME]};`, m.fields[F.GEOMETRY]];
const identity = (m: MappingLine) =>
  [F.PRODUCER, F.NAME, F.KEYTYPE, F.KEY, F.GEOMETRY, F.LEVELID].map((i) => m.fields[i]).join(";") + `;${m.level}`;
const enabled = (m: MappingLine) => m.fields[F.SEARCH]?.startsWith("E");

export function describe(m: MappingLine): string {
  if (m.levelId === null) return m.fields[F.LEVELID] ?? "?";
  const lev = m.level === Infinity ? m.fields[F.LEVEL] : String(m.level);
  return `${m.fields[F.KEY]} ${LEVEL_NAMES[m.levelId] ?? "level"}(${m.levelId}):${lev}`;
}

function compareGroups(a: MappingLine, b: MappingLine): number {
  const [ga, gb] = [sortGroupOf(a), sortGroupOf(b)];
  return ga[0] < gb[0] ? -1 : ga[0] > gb[0] ? 1 : ga[1] < gb[1] ? -1 : ga[1] > gb[1] ? 1 : 0;
}

/** The order of lines inside a group: rule rank, then level id and level unless equals keep file order. */
function levelKey(rules: Rules, m: MappingLine): [number, number, number] {
  if (m.levelId === null) return [2000, 0, 0];
  const { rank, fileOrder } = rules.rank(m.fields[F.KEY], m.levelId, m.level);
  return fileOrder ? [rank, 0, 0] : [rank, m.levelId, m.level];
}

function lessThan(a: [number, number, number], b: [number, number, number]): boolean {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

export interface MappingIssue {
  level: "error" | "warning" | "notice";
  message: string;
}

/** One automatically written line and what merging it would mean. */
export interface MergeItem {
  /** The line as the engine wrote it. */
  auto: string;
  /** The line to insert: the auto line with fixes applied (interpolation methods). */
  line: string;
  status: "new" | "present" | "invalid";
  /** For "present": where. */
  presentIn?: string;
  group: string;
  /** The group's default before the merge, and with the line in rule order. */
  defaultBefore?: string;
  defaultInRuleOrder?: string;
  /** True if inserting in rule order would change the group's default. */
  changesDefault: boolean;
  issues: MappingIssue[];
}

/** grid-files FMI parameter definitions (fmi_parameters.csv): name → "area;time;level". */
export type ParameterDefinitions = Map<string, string>;

/** Reads fmi_parameters.csv style files: id;name;units;description;area;time;level;precision. */
export function parseParameterDefinitions(texts: string[]): ParameterDefinitions {
  const defs: ParameterDefinitions = new Map();
  for (const text of texts)
    for (const line of text.split("\n")) {
      if (!line.trim() || line.startsWith("#")) continue;
      const f = line.split(";");
      if (f.length >= 7 && f[1] && !defs.has(f[1])) defs.set(f[1], [f[4], f[5], f[6]].join(";"));
    }
  return defs;
}

export interface MergeOptions {
  rules?: Rules;
  /** grid-files parameter definitions: without them generic lines are recognised by their text only. */
  definitions?: ParameterDefinitions;
  /** Other mapping files (all the engine reads): a line mapped there counts as present. */
  otherFiles?: Array<{ name: string; text: string }>;
}

/** Interpolation checks and fixes for a new line, given the file it goes to. */
function checkMethods(line: MappingLine, main: MappingLine[], definitions?: ParameterDefinitions): { fixed: string[]; issues: MappingIssue[] } {
  const f = [...line.fields];
  const issues: MappingIssue[] = [];
  const key = f[F.KEY];
  if (definitions) {
    if (f[F.KEYTYPE] === "2" && !definitions.has(key))
      issues.push({ level: "warning", message: `${key} has no grid-files parameter definition: the engine wrote the generic interpolation methods 1;1;1 and search flag D` });
  } else {
    // The engine writes "1;1;1;0;D;;;;" when grid-files has no definition for the parameter.
    const generic =
      f[F.AREA] === "1" && f[F.TIME] === "1" && f[F.LEVELINTERP] === "1" && f[F.GROUPFLAGS] === "0" && f[F.SEARCH] === "D" && f.slice(MIN_FIELDS).every((x) => x === "");
    if (generic)
      issues.push({ level: "notice", message: `${key} may have no grid-files parameter definition (generic methods 1;1;1 and flag D)` });
  }
  const same = main.filter((m) => m.valid && m.fields[F.KEY] === key && m.fields[F.KEYTYPE] === f[F.KEYTYPE]);
  if (same.length > 0) {
    const counts = new Map<string, number>();
    for (const m of same) {
      const t = [m.fields[F.AREA], m.fields[F.TIME], m.fields[F.LEVELINTERP]].join(";");
      counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    const [common] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    const mine = [f[F.AREA], f[F.TIME], f[F.LEVELINTERP]].join(";");
    if (mine !== common) {
      issues.push({ level: "warning", message: `${key}: interpolation ${mine}, but the file's other ${key} mappings mostly use ${common} (used)` });
      [f[F.AREA], f[F.TIME], f[F.LEVELINTERP]] = common.split(";");
    }
  }
  if (DIRECTION_PATTERNS.some((p) => glob(p, key))) {
    const a = f[F.AREA];
    if (a !== "2" && !(/^\d+$/.test(a) && Number(a) >= 500)) {
      issues.push({ level: "error", message: `direction parameter ${key} needs nearest (2) area interpolation, not ${a} (fixed)` });
      f[F.AREA] = "2";
    }
  }
  return { fixed: f, issues };
}

export interface MergePlan {
  items: MergeItem[];
}

/** Analyses the auto lines against a mapping file. Nothing is changed. */
export function planMappingMerge(mainText: string, autoLines: string[], options: MergeOptions = {}): MergePlan {
  const rules = options.rules ?? new Rules();
  const main = parseMappings(mainText);
  const present = new Map<string, string>();
  for (const m of main) if (m.valid) present.set(identity(m), `this file line ${m.lineno}`);
  for (const o of options.otherFiles ?? [])
    for (const m of parseMappings(o.text)) if (m.valid && !present.has(identity(m))) present.set(identity(m), `${o.name} line ${m.lineno}`);

  const items: MergeItem[] = [];
  const seen = new Set<string>();
  for (const raw of autoLines) {
    const text = raw.replace(/\r$/, "");
    if (!text.trim() || text.startsWith("#")) continue;
    const a = toLine(text, 0);
    if (!a.valid) {
      items.push({ auto: text, line: text, status: "invalid", group: "", changesDefault: false, issues: [{ level: "error", message: "not a mapping line" }] });
      continue;
    }
    const id = identity(a);
    if (seen.has(id)) continue;
    seen.add(id);
    const group = groupOf(a);
    if (present.has(id)) {
      items.push({ auto: text, line: text, status: "present", presentIn: present.get(id), group, changesDefault: false, issues: [] });
      continue;
    }
    const { fixed, issues } = checkMethods(a, main, options.definitions);
    const members = main.filter((m) => m.valid && groupOf(m) === group);
    const current = members.find(enabled);
    const fixedLine = toLine(fixed.join(";"), 0);
    let ruleDefault: MappingLine | undefined = current;
    if (enabled(fixedLine)) {
      // In level order the new line lands before the current default only if it ranks better.
      const beatsCurrent = !current || lessThan(levelKey(rules, fixedLine), levelKey(rules, current));
      ruleDefault = beatsCurrent ? fixedLine : current;
    }
    const changesDefault = !!current && ruleDefault === fixedLine;
    if (enabled(fixedLine) && !current && members.length > 0)
      issues.push({ level: "notice", message: `the group has no enabled (E) mapping yet: this line becomes its default` });
    if (changesDefault)
      issues.push({
        level: "warning",
        message: `in level order this line would replace the default ${describe(current!)} with ${describe(fixedLine)}; by default it is inserted after the current default`,
      });
    items.push({
      auto: text,
      line: fixed.join(";"),
      status: "new",
      group,
      defaultBefore: current ? describe(current) : undefined,
      defaultInRuleOrder: ruleDefault ? describe(ruleDefault) : undefined,
      changesDefault,
      issues,
    });
  }
  return { items };
}

export interface MergeChoice {
  /** The line to insert (normally MergeItem.line). */
  line: string;
  /** Put the line in level order even if that changes the group's default. */
  newDefault?: boolean;
}

/**
 * Inserts lines into a mapping file and returns the new text. Existing lines are kept byte
 * for byte and in their order; each new line goes into its group in level order, but after
 * the group's current default unless `newDefault`; a new group goes where its name sorts.
 */
export function mergeMappings(mainText: string, choices: MergeChoice[], rules = new Rules()): string {
  const rawLines = mainText.split("\n");
  const trailingNewline = mainText.endsWith("\n");
  if (trailingNewline) rawLines.pop();
  // Working list: data lines with their position (index into rawLines), and inserted lines.
  interface Entry {
    m: MappingLine;
    after: number; // insert after this raw line index (-1 = before everything)
    order: number;
  }
  const data = rawLines
    .map((l, i) => [l, i] as const)
    .filter(([l]) => l.trim() !== "" && !l.startsWith("#"))
    .map(([l, i]) => ({ m: toLine(l, i + 1), raw: i }));
  const firstData = data[0]?.raw ?? rawLines.length;
  const inserted: Entry[] = [];
  let order = 0;
  for (const choice of choices) {
    const n = toLine(choice.line, 0);
    if (!n.valid) throw new Error(`not a mapping line: ${choice.line}`);
    const group = groupOf(n);
    // The group as it is now, including lines inserted before this one.
    const members = [
      ...data.filter((d) => d.m.valid && groupOf(d.m) === group).map((d) => ({ m: d.m, after: d.raw, order: -1 })),
      ...inserted.filter((e) => groupOf(e.m) === group),
    ].sort((x, y) => x.after - y.after || x.order - y.order);
    let after: number;
    if (members.length === 0) {
      // A new group: after the last data line whose group sorts before it.
      const before = data.filter((d) => d.m.valid && compareGroups(d.m, n) < 0);
      after = before.length ? before[before.length - 1].raw : firstData - 1;
    } else {
      const key = levelKey(rules, n);
      let pos = members.findIndex((x) => lessThan(key, levelKey(rules, x.m)));
      if (pos < 0) pos = members.length;
      if (!choice.newDefault && enabled(n)) {
        // Only a default the file already had is kept; lines inserted now are ordered by level.
        const def = members.findIndex((x) => x.order < 0 && enabled(x.m));
        if (def >= 0 && pos <= def) pos = def + 1;
      }
      // Insert after the member before pos (or before the first member: after the line preceding it).
      after = pos === 0 ? precedingData(data, members[0].after, firstData) : members[pos - 1].after;
    }
    inserted.push({ m: n, after, order: order++ });
  }
  const out: string[] = [];
  const byAfter = new Map<number, Entry[]>();
  for (const e of inserted) byAfter.set(e.after, [...(byAfter.get(e.after) ?? []), e]);
  for (const list of byAfter.values()) list.sort((a, b) => a.order - b.order);
  for (const e of byAfter.get(-1) ?? []) out.push(e.m.text);
  rawLines.forEach((l, i) => {
    out.push(l);
    for (const e of byAfter.get(i) ?? []) out.push(e.m.text);
  });
  return out.join("\n") + (trailingNewline ? "\n" : "");
}

/** The raw index after which to insert so that a line lands before data line `raw` and its comments. */
function precedingData(data: Array<{ raw: number }>, raw: number, firstData: number): number {
  const prev = data.filter((d) => d.raw < raw).at(-1);
  return prev ? prev.raw : firstData - 1;
}

export interface MappingLint {
  rule: "grid-mapping-default" | "grid-mapping-direction" | "grid-mapping-duplicate";
  level: "error" | "warning";
  lineno: number;
  message: string;
  detail: string;
}

/**
 * Checks a mapping file: groups whose default (first E line) is a worse level than another E
 * line of the group, direction parameters without nearest interpolation, and the same mapping
 * written twice (the first one wins).
 */
export function lintMappings(text: string, rules = new Rules()): MappingLint[] {
  const out: MappingLint[] = [];
  const lines = parseMappings(text).filter((m) => m.valid);
  const groups = new Map<string, MappingLine[]>();
  const seen = new Map<string, MappingLine>();
  for (const m of lines) {
    groups.set(groupOf(m), [...(groups.get(groupOf(m)) ?? []), m]);
    const id = identity(m);
    const first = seen.get(id);
    if (first) out.push({ rule: "grid-mapping-duplicate", level: "warning", lineno: m.lineno, message: `${describe(m)} of ${m.fields[F.PRODUCER]};${m.fields[F.NAME]} is also mapped on line ${first.lineno}, which wins`, detail: id });
    else seen.set(id, m);
    const key = m.fields[F.KEY];
    const area = m.fields[F.AREA];
    if (DIRECTION_PATTERNS.some((p) => glob(p, key)) && area !== "2" && !(/^\d+$/.test(area) && Number(area) >= 500))
      out.push({ rule: "grid-mapping-direction", level: "warning", lineno: m.lineno, message: `direction parameter ${key} uses area interpolation ${area}; nearest (2) is expected`, detail: `${groupOf(m)}|${m.lineno}` });
  }
  for (const [group, members] of groups) {
    const enabledLines = members.filter(enabled);
    if (enabledLines.length < 2) continue;
    const current = enabledLines[0];
    const best = enabledLines.reduce((b, m) => (lessThan(levelKey(rules, m), levelKey(rules, b)) ? m : b), current);
    if (best !== current && best.fields[F.KEY] === current.fields[F.KEY])
      out.push({
        rule: "grid-mapping-default",
        level: "warning",
        lineno: current.lineno,
        message: `${current.fields[F.PRODUCER]};${current.fields[F.NAME]}: the default level is ${describe(current)}, but ${describe(best)} (line ${best.lineno}) is enabled too and ranks better`,
        detail: group,
      });
  }
  return out;
}
