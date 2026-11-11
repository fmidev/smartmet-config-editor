import type { Document, Group, Scalar, ScalarType, Value } from "../libconfig/tree.js";
import { Secret } from "../secrets.js";
import type { GridConfig } from "./parse.js";

/**
 * A grid-files configuration as a settings tree, so module schemas can check it like libconfig.
 * Values are text in this format; a scalar's type says how it is written: quoted text is
 * "string" (marked quoted), unquoted text is an int, a float, a bool (true/false/yes/no) or
 * else an unquoted string. Top-level VARIABLE definitions are left out: they are not settings.
 */

/** Scalars converted from grid attributes carry how they were written. */
export interface GridScalar extends Scalar {
  quoted?: boolean;
}

function scalarOf(text: string | Secret, loc: Scalar["loc"]): GridScalar {
  if (text instanceof Secret) return { kind: "scalar", type: "string", value: text, loc, quoted: true };
  const t = text.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"'))
    return { kind: "scalar", type: "string", value: t.slice(1, -1), loc, quoted: true };
  let type: ScalarType = "string";
  let value: string | number | boolean = t;
  if (/^[-+]?\d+$/.test(t)) {
    value = Number(t);
    type = Math.abs(value) > 2147483647 ? "int64" : "int";
  } else if (/^[-+]?(\d+\.\d*|\.\d+|\d+)([eE][-+]?\d+)?$/.test(t)) {
    value = Number(t);
    type = "float";
  } else if (/^(true|false|yes|no)$/i.test(t)) {
    value = /^(true|yes)$/i.test(t);
    type = "bool";
  }
  return { kind: "scalar", type, value, loc, quoted: false };
}

function child(group: Group, name: string, make: () => Value, loc: Scalar["loc"]): Value {
  const existing = group.members.find((m) => m.name.toLowerCase() === name.toLowerCase());
  if (existing) return existing.value;
  const value = make();
  group.members.push({ name, value, loc });
  return value;
}

export function gridToDocument(grid: GridConfig): Document {
  const root: Group = { kind: "group", members: [], loc: { file: grid.file, line: 0 } };
  const containers = new Map<string, "array" | "list">();
  for (const a of grid.attributes) {
    if (a.name.endsWith("[]")) containers.set(a.name.slice(0, -2).toLowerCase(), "array");
    if (a.name.endsWith("()")) containers.set(a.name.slice(0, -2).toLowerCase(), "list");
  }
  for (const a of grid.attributes) {
    if (a.name.endsWith("[]") || a.name.endsWith("()")) continue;
    if (/^[A-Z][A-Z0-9_]*$/.test(a.name)) continue; // a variable definition
    let text: string | Secret = a.value;
    if (!(text instanceof Secret)) {
      const quoted = text.trim().startsWith('"');
      try {
        // value() expands $(VAR) and removes the quotes; keep them visible for the type check.
        const expanded = grid.value(a);
        text = quoted && typeof expanded === "string" ? `"${expanded}"` : expanded;
      } catch {
        // an unknown variable: checked elsewhere; validate the text as written
      }
    }
    const parts = a.name.split(".");
    let current: Value = root;
    let prefix = "";
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const last = i === parts.length - 1;
      prefix = prefix ? `${prefix}.${part}` : part;
      if (current.kind === "array" || current.kind === "list") {
        const index = Number(part);
        if (!Number.isInteger(index)) break;
        if (last) {
          if (current.kind === "array") current.items[index] = scalarOf(text, a.loc);
          else current.items[index] = scalarOf(text, a.loc);
        } else {
          current.items[index] ??= { kind: "group", members: [], loc: a.loc };
          current = current.items[index]!;
        }
        continue;
      }
      if (current.kind !== "group") break;
      if (last) {
        const existing = current.members.find((m) => m.name.toLowerCase() === part.toLowerCase());
        if (existing) existing.value = scalarOf(text, a.loc);
        else current.members.push({ name: part, value: scalarOf(text, a.loc), loc: a.loc });
        break;
      }
      const kind = containers.get(prefix.toLowerCase());
      const loc = a.loc;
      current = child(current, part, () => (kind ? { kind, items: [], loc } : { kind: "group", members: [], loc }) as Value, loc);
    }
  }
  // Holes in arrays (from @remove) would be undefined; drop them.
  const compact = (v: Value) => {
    if (v.kind === "group") v.members.forEach((m) => compact(m.value));
    if (v.kind === "list") {
      v.items = v.items.filter(Boolean);
      v.items.forEach(compact);
    }
    if (v.kind === "array") v.items = v.items.filter(Boolean);
  };
  compact(root);
  return { file: grid.file, root, files: grid.files, comments: [], includes: grid.includes };
}
