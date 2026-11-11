import type { Loc } from "../types.js";
import type { Secret } from "../secrets.js";

/** Scalar types as libconfig distinguishes them. */
export type ScalarType = "int" | "int64" | "float" | "bool" | "string";

/** Byte offsets in loc.file: [start, end). */
export interface Range {
  start: number;
  end: number;
}

export interface Scalar {
  kind: "scalar";
  type: ScalarType;
  value: number | boolean | string | Secret;
  loc: Loc;
  range?: Range;
  /**
   * The line libconfig itself reports (config_setting_source_line). For string elements of lists
   * and arrays it is the line of the token after the string, which the parser needs to see.
   */
  libconfigLine?: number;
}

export interface Group {
  kind: "group";
  members: Setting[];
  loc: Loc;
  /** From "{" to "}"; absent for the root group. */
  range?: Range;
}

/** A list `( ... )`: values of any kind. */
export interface List {
  kind: "list";
  items: Value[];
  loc: Loc;
  range?: Range;
}

/** An array `[ ... ]`: scalars of one type. */
export interface ArrayValue {
  kind: "array";
  items: Scalar[];
  loc: Loc;
  range?: Range;
}

export type Value = Scalar | Group | List | ArrayValue;

/** A named setting in a group. */
export interface Setting {
  name: string;
  value: Value;
  loc: Loc;
  /** From the name to the value's end, including a ";" or "," terminator. */
  range?: Range;
}

/** A comment and where it is: `trailing` comments follow code on the same line. */
export interface Comment {
  text: string;
  loc: Loc;
  trailing: boolean;
}

/** A parsed libconfig file with everything it included. */
export interface Document {
  file: string;
  root: Group;
  /** Every file read, the main file first. */
  files: string[];
  comments: Comment[];
  /** Every @include with its resolved target. */
  includes: Array<{ target: string; loc: Loc }>;
}

/** Finds a member of a group by name. */
export function member(group: Group, name: string): Setting | undefined {
  return group.members.find((m) => m.name === name);
}

/**
 * Looks up a path such as "a.b", "a.[2].c" or "a[2].c" from a group, as libconfig's lookup does.
 */
export function lookup(root: Group, path: string): Value | undefined {
  let current: Value = root;
  for (const part of splitPath(path)) {
    if (typeof part === "number") {
      if (current.kind !== "list" && current.kind !== "array") return undefined;
      const item: Value | undefined = current.items[part];
      if (!item) return undefined;
      current = item;
    } else {
      if (current.kind !== "group") return undefined;
      const m = member(current, part);
      if (!m) return undefined;
      current = m.value;
    }
  }
  return current;
}

function splitPath(path: string): Array<string | number> {
  const parts: Array<string | number> = [];
  for (const piece of path.split(".")) {
    if (piece === "") continue;
    const m = /^([^[\]]*)((?:\[\d+\])*)$/.exec(piece);
    if (!m) {
      parts.push(piece);
      continue;
    }
    if (m[1]) parts.push(m[1]);
    for (const idx of m[2].matchAll(/\[(\d+)\]/g)) parts.push(Number(idx[1]));
  }
  return parts;
}

/** Calls `fn` for every scalar in the tree with its path. */
export function walkScalars(
  value: Value,
  fn: (scalar: Scalar, path: string, name: string | undefined) => void,
  path = "",
  name?: string,
): void {
  switch (value.kind) {
    case "scalar":
      fn(value, path, name);
      break;
    case "group":
      for (const m of value.members) walkScalars(m.value, fn, path ? `${path}.${m.name}` : m.name, m.name);
      break;
    case "list":
    case "array":
      value.items.forEach((item, i) => walkScalars(item, fn, `${path}.[${i}]`, name));
      break;
  }
}
