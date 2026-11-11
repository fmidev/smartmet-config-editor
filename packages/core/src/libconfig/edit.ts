import type { Document, Group, Setting, Value } from "./tree.js";

/**
 * Minimal, formatting-preserving edits of libconfig files: only the bytes that must change
 * change. An edit is planned against a parsed document and applied to the text of one file; the
 * caller re-parses the result to verify it.
 */

/** A value to write. */
export type Literal =
  | { type: "int" | "int64" | "float"; value: number }
  | { type: "bool"; value: boolean }
  | { type: "string"; value: string }
  | { type: "array"; items: Literal[] };

/** A change of one file: replace bytes [start, end) with text. */
export interface TextEdit {
  file: string;
  start: number;
  end: number;
  text: string;
}

export class EditError extends Error {}

function escapeString(s: string): string {
  return s.replace(/[\\"\n\r\t\f]|[\x00-\x1f]/g, (c) => {
    switch (c) {
      case "\\":
        return "\\\\";
      case '"':
        return '\\"';
      case "\n":
        return "\\n";
      case "\r":
        return "\\r";
      case "\t":
        return "\\t";
      case "\f":
        return "\\f";
      default:
        return `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`;
    }
  });
}

/** libconfig source text for a value. */
export function formatLiteral(l: Literal): string {
  switch (l.type) {
    case "int":
      if (!Number.isInteger(l.value) || l.value > 2147483647 || l.value < -2147483648)
        throw new EditError(`${l.value} is not a 32-bit integer`);
      return String(l.value);
    case "int64":
      if (!Number.isSafeInteger(l.value)) throw new EditError(`${l.value} is not an integer`);
      return `${l.value}L`;
    case "float": {
      if (!Number.isFinite(l.value)) throw new EditError(`${l.value} is not a finite number`);
      const s = String(l.value);
      return /[.eE]/.test(s) ? s : `${s}.0`;
    }
    case "bool":
      return l.value ? "true" : "false";
    case "string":
      return `"${escapeString(l.value)}"`;
    case "array": {
      const types = new Set(l.items.map((i) => (i.type === "int64" ? "int" : i.type)));
      if (types.size > 1) throw new EditError("array elements must have one type");
      if (types.has("array")) throw new EditError("arrays cannot contain arrays");
      return `[${l.items.map(formatLiteral).join(", ")}]`;
    }
  }
}

type Part = string | number;

function splitPath(path: string): Part[] {
  const parts: Part[] = [];
  for (const piece of path.split(".")) {
    const m = /^\[(\d+)\]$/.exec(piece);
    if (m) parts.push(Number(m[1]));
    else if (piece) parts.push(piece);
  }
  return parts;
}

/** The group a path leads to, following list indexes; undefined if it does not exist. */
function findValue(root: Group, parts: Part[]): Value | undefined {
  let v: Value = root;
  for (const p of parts) {
    if (typeof p === "number") {
      if (v.kind !== "list" && v.kind !== "array") return undefined;
      const item: Value | undefined = v.items[p];
      if (!item) return undefined;
      v = item;
    } else {
      if (v.kind !== "group") return undefined;
      const m: Setting | undefined = v.members.find((s) => s.name === p);
      if (!m) return undefined;
      v = m.value;
    }
  }
  return v;
}

function findSetting(root: Group, parts: Part[]): Setting | undefined {
  const name = parts.at(-1);
  if (typeof name !== "string") return undefined;
  const parent = findValue(root, parts.slice(0, -1));
  return parent?.kind === "group" ? parent.members.find((m) => m.name === name) : undefined;
}

function lineStartOf(text: string, pos: number): number {
  return text.lastIndexOf("\n", pos - 1) + 1;
}

function indentOf(text: string, pos: number): string {
  const start = lineStartOf(text, pos);
  return /^[ \t]*/.exec(text.slice(start))![0];
}

/** The indentation unit used by the file: a tab, or the smallest space indentation. */
function indentUnit(text: string): string {
  if (/^\t/m.test(text)) return "\t";
  const sizes = [...text.matchAll(/^( +)\S/gm)].map((m) => m[1].length);
  const unit = sizes.length ? Math.min(...sizes) : 2;
  return " ".repeat(Math.min(Math.max(unit, 2), 8));
}

/** How siblings write a setting: ":" or "=", and ";" or "," after the value. */
function styleOf(text: string, group: Group): { sep: string; term: string } {
  // Groups are often written "name: {" while values use "="; prefer a sibling with a value.
  const last = [...group.members].reverse().find((m) => m.value.kind === "scalar" || m.value.kind === "array") ?? group.members.at(-1);
  if (!last?.range || !last.value.range) return { sep: " = ", term: ";" };
  const between = text.slice(last.range.start + last.name.length, last.value.range.start).trim();
  const after = text.slice(last.value.range.end, last.range.end).trim();
  return { sep: between === ":" ? ": " : " = ", term: after === "," ? "," : ";" };
}

function nested(names: string[], leaf: string, sep: string): string {
  // a.b.c = v  →  a: { b: { c = v; }; }
  let text = `${names.at(-1)}${sep}${leaf};`;
  for (let i = names.length - 2; i >= 0; i--) text = `${names[i]}: { ${text} };`;
  return text;
}

/**
 * Plans setting a value. An existing setting gets its value replaced; a missing one is added to
 * its group (and missing groups on the way are created) in the style of its siblings.
 */
export function planSet(doc: Document, path: string, literal: Literal, read: (file: string) => string): TextEdit {
  const parts = splitPath(path);
  const valueText = formatLiteral(literal);
  const existing = findSetting(doc.root, parts);
  if (existing) {
    if (existing.value.kind === "group" || existing.value.kind === "list")
      throw new EditError(`${path} is a ${existing.value.kind}; set its members instead`);
    const r = existing.value.range!;
    return { file: existing.value.loc.file, start: r.start, end: r.end, text: valueText };
  }
  // The deepest existing group on the path.
  let depth = parts.length - 1;
  let parent: Value | undefined;
  for (; depth >= 0; depth--) {
    parent = findValue(doc.root, parts.slice(0, depth));
    if (parent) break;
  }
  if (!parent || parent.kind !== "group") throw new EditError(`${parts.slice(0, depth).join(".")} is not a group`);
  const names = parts.slice(depth);
  if (names.some((n) => typeof n === "number")) throw new EditError(`list element ${path} does not exist`);
  const file = parent === doc.root ? doc.file : parent.loc.file;
  const text = read(file);
  const { sep, term } = styleOf(text, parent);
  const entry = nested(names as string[], valueText, sep).replace(/;$/, term);

  if (parent === doc.root) {
    const prefix = text.length === 0 || text.endsWith("\n") ? "" : "\n";
    return { file, start: text.length, end: text.length, text: `${prefix}${entry}\n` };
  }
  const close = parent.range!.end - 1; // the "}"
  const closeLineStart = lineStartOf(text, close);
  if (text.slice(closeLineStart, close).trim() === "") {
    // "}" on its own line: a new line before it, indented like the siblings.
    const last = parent.members.at(-1);
    const indent = last?.range ? indentOf(text, last.range.start) : indentOf(text, close) + indentUnit(text);
    return { file, start: closeLineStart, end: closeLineStart, text: `${indent}${entry}\n` };
  }
  // An inline group "{ a = 1; }".
  const before = text.slice(0, close);
  const pad = /\s$/.test(before) ? "" : " ";
  return { file, start: close, end: close, text: `${pad}${entry} ` };
}

/** Plans removing a setting, with its line(s) and trailing comment when nothing else is on them. */
export function planRemove(doc: Document, path: string, read: (file: string) => string): TextEdit {
  const setting = findSetting(doc.root, splitPath(path));
  if (!setting?.range) throw new EditError(`${path} is not set`);
  const file = setting.loc.file;
  const text = read(file);
  let { start, end } = setting.range;
  const lineStart = lineStartOf(text, start);
  const nl = text.indexOf("\n", end);
  const lineEnd = nl < 0 ? text.length : nl;
  const rest = text.slice(end, lineEnd).trim();
  if (text.slice(lineStart, start).trim() === "" && (rest === "" || rest.startsWith("#") || rest.startsWith("//"))) {
    start = lineStart;
    end = nl < 0 ? text.length : nl + 1;
  } else {
    while (end < lineEnd && (text[end] === " " || text[end] === "\t")) end++;
  }
  return { file, start, end, text: "" };
}

export function applyEdit(text: string, edit: TextEdit): string {
  return text.slice(0, edit.start) + edit.text + text.slice(edit.end);
}

/**
 * Plans setting a value for some hosts only: in the `overrides` entry whose names are exactly
 * these hosts (created if needed, and `overrides` itself too), as spine's host overrides read it.
 */
export function planOverride(
  doc: Document,
  hosts: string[],
  path: string,
  literal: Literal,
  read: (file: string) => string,
): TextEdit {
  if (hosts.length === 0) throw new EditError("No hosts given");
  const wanted = [...hosts].sort().join("\n");
  const overrides = doc.root.members.find((m) => m.name === "overrides");
  if (overrides && overrides.value.kind !== "list") throw new EditError("overrides is not a list");
  const list = overrides?.value.kind === "list" ? overrides.value : undefined;
  const index = list?.items.findIndex((item) => {
    if (item.kind !== "group") return false;
    const names = item.members.find((m) => m.name === "name")?.value;
    if (!names || (names.kind !== "array" && names.kind !== "list")) return false;
    return names.items.map((n) => (n.kind === "scalar" ? String(n.value) : "")).sort().join("\n") === wanted;
  });
  if (list && index !== undefined && index >= 0) return planSet(doc, `overrides.[${index}].${path}`, literal, read);

  const parts = splitPath(path);
  if (parts.some((p) => typeof p === "number")) throw new EditError("Host overrides cannot set list elements");
  const names = formatLiteral({ type: "array", items: hosts.map((h) => ({ type: "string", value: h })) });
  const entry = `{ name = ${names}; ${nested(parts as string[], formatLiteral(literal), " = ")} }`;
  const file = list ? overrides!.loc.file : doc.file;
  const text = read(file);
  if (!list) {
    const unit = indentUnit(text);
    const prefix = text.length === 0 || text.endsWith("\n") ? "" : "\n";
    return { file, start: text.length, end: text.length, text: `${prefix}overrides:\n(\n${unit}${entry}\n);\n` };
  }
  const close = list.range!.end - 1; // the ")"
  const last = list.items.at(-1);
  if (!last?.range) {
    const indent = indentOf(text, close) + indentUnit(text);
    return { file, start: list.range!.start + 1, end: close, text: `\n${indent}${entry}\n${indentOf(text, close)}` };
  }
  const between = text.slice(last.range.end, close);
  const m = /^([\s\S]*?)(\s*)$/.exec(between)!;
  const content = m[1].includes(",") ? m[1] : `,${m[1]}`;
  const indent = indentOf(text, last.range.start);
  const ws = m[2].includes("\n") ? m[2] : ` `;
  const sep = m[2].includes("\n") ? `\n${indent}` : " ";
  return { file, start: last.range.end, end: close, text: `${content}${sep}${entry}${ws}` };
}
